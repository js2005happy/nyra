// src/cliArgs.ts — CLI 轻量前奏层（第 28 批）：USAGE 文本、语言初始化、
// 参数解析。只依赖 version（VERSION）/ i18n / subcommands 三个轻模块，
// 不拉 cli.ts 本体与 agent/tools 核心——独立入口 shim（src/entry.ts）
// 靠它在 --help/--version 时走快路径。cli.ts 从这里 import 并 re-export，
// 既有调用方与测试的导入路径不变。
import { VERSION } from "./version.ts";
import { subcommandSet } from "./subcommands.ts";
import { t, getLang, setLang, detectLang, extractLangFlag } from "./i18n.ts";

export const USAGE = `Nyra ${VERSION}（Node 运行时）

用法：
nyra "任务" [--provider 名字] [--mode readonly|auto|full|creator]   一次性执行任务
nyra "任务" [--quiet]   安静输出：只显示最终回复与错误，不显示过程细节
nyra "任务" --image <图片路径> [--image ...] [--video <视频路径或链接>]   带图/视频做任务（图片 PNG/JPEG/WebP/GIF，视频先抽帧；模型须支持看图，详见 docs/vision.md）
nyra --voice <音频路径> ["任务"]   语音指挥：先转文字再当任务跑（wav/mp3/m4a/ogg/flac；本地 whisper 优先、云端兜底，详见 docs/voice.md）
nyra "任务" --speak   任务跑完后把结果读出来（默认关；只读结果前 500 字）
nyra voice <status|speak <文字>|enable-tts|disable-tts>   语音：看配置与可用性、读一段文字、开关自动回读（详见 docs/voice.md）
nyra voice call <start|answer|decline|end|status|list|segment|confirm|note|notes|hooks>   实时语音通话：建通话、喂音频段落转写、可选回读（本地 whisper 优先，云端默认关；详见 docs/voice.md）
nyra voice livekit <status|enable|disable|token|call>   LiveKit 一对一语音通话：VAD→STT→LLM→TTS 级联，默认关（显式 opt-in；凭据只走环境变量；详见 docs/voice-livekit.md）
nyra voice bridge <mint|verify|revoke|list>   语音桥短期凭证：给手机签发有时效、最小权限、可吊销的语音凭证（手机不存长期密钥；详见 docs/voice-bridge.md）
nyra voice bridge <mint|verify|revoke|list>   语音桥短期凭证：给手机签发有时效、最小权限、可吊销的语音凭证（手机不存长期密钥；详见 docs/voice-bridge.md）
nyra video <call|signal|ice>   视频通话 + 按需视觉采样：信令 + TURN + ICE 直连传输，帧按需看（本地优先，云端默认关；详见 docs/video-call.md）
nyra phone <status|screen|pair|action|keepalive|selfcheck|stop|setup>   手机操作：读屏 + 配对 + 动作执行 + vivo 保活 + 自检（中继未配时 screen 报未连接；详见 docs/phone-operation.md）
nyra hub <status|devices|register|task|send|result|approve|card|remote|relay|connect>   跨设备 Hub：设备注册 + task 信封 + 审批回原设备 + @设备名指派 + Remote control 开关 + WebSocket 中继传输（本机回环/局域网；详见 docs/hub.md）
nyra mode <status|ask|autonomous>   具名模式开关：ask（默认）/ autonomous（显式 opt-in；花钱/对外发/删改仍先问，详见 docs/mode.md）
nyra runs <list|show <运行 id>>   运行步骤回放：每步用了什么工具、成败、耗时（只读，详见 docs/mode.md）
--max-cost <美元>   单次运行支出上限（超限即停）
nyra [--verbose]                                         进入交互模式（默认简洁；--verbose 显示过程细节）
nyra --help                    显示帮助（不用 Key、不联网）
nyra --version                 显示版本
nyra --list-providers          列出所有可用 provider（内置预设 + 自定义）
nyra --list-models [--provider 名字]   列出该来源的已知模型
nyra --list-profiles           列出已配置的 provider 档案
nyra --list-skills             列出已加载的技能
nyra --list-sessions           列出历史会话
nyra --list-mcp                列出已配置的 MCP 服务器与预置
nyra ui [--host 127.0.0.1] [--port 8765] [--pair] [--open]   启动 gateway 网页界面
nyra ui --print-url-json --exit-on-stdin-close   桌面外壳模式：stdout 首行一行 JSON，stdin 关闭即退出
nyra gw <sessions|send|view|approve|rewind|info|clients|presence|presence-heartbeat|schedule|mode-requests|mode-confirm>   连正在跑的 gateway 当客户端（clients：最近用过哪些客户端；presence：桌面是否活跃、手机通知推不推；presence-heartbeat：报一次心跳）
nyra update-check   手动检查一次新版本（默认关闭：须先在设置里开启更新检查，否则不联网）
nyra --compact <会话 ID>       压缩指定会话后退出
REPL：/context 查看上下文占用；/compact focus <关键词> 按重点压缩会话（详见 docs/context.md）
nyra --resume <会话 ID>        继续指定会话
nyra --resume-run <运行 ID>    从运行记录断点续跑
nyra evidence verify <运行 ID>   独立复核运行的证据链（工具调用 → 产物 → 校验结果，详见 docs/evidence.md）
nyra timeline <运行 ID> [--verbose] [--json] [--out <路径>]   执行时间线：按时间重建一次多 agent 任务（只读回放，不重新执行，详见 docs/timeline.md）
nyra replay <运行 ID> [--verbose]   会话回放：按轮次逐步重现一次运行的关键步骤（只读，不重新执行）
nyra regression <list|precipitate --run <运行 ID>|remove <用例 id>|status <用例 id> <open|verified|retired>>   回归测例库：把一次运行的失败步骤沉淀为回归用例（只记元数据，不调模型、不自动重跑，详见 docs/regression.md）
nyra contract <create|list|show|activate|attach|verify|mark-item|remove|stats>   交付契约：接单时先定验收标准（交付物 + 检查清单），跑完逐项打分，全部通过才算被接受（详见 docs/delivery-contract.md）
nyra golden <add|list|show|remove|run|rescore>   Golden 测试集：固定输入 + 期望输出 + 期望工具轨迹，跑分看结果分与轨迹分（详见 docs/delivery-contract.md）
nyra "任务" --contract <契约 id>   本次运行挂上已激活的交付契约，收尾逐项打分进运行报告
nyra kanban <create|list|show|start|fail|review|decide|verify|done|reset|remove|tick|sweep>   持久任务板：任务是账本里的一行，崩溃不丢、熔断进 blocked、完成须附验证证据（详见 docs/kanban.md）
nyra goal <create|list|show|add-item|start-item|verify-item|complete|pause|resume|cancel|instruct|link|split>   长目标对象：目标陈述 + 动态进度清单 + 逐项验证，全部通过才标完成；中途加指令不丢目标，可暂停/恢复/取消（详见 docs/goal-object.md）
nyra subagent <list|show|register|heartbeat|sweep|resume|suspend|stop|confirm-stopped|cancel-stop|steer|preset>   崩溃自续：子 agent 持久行 + 心跳检查点 + 启动扫荡 + 先验状态再续跑 + 单点停止 + 单点引导；preset 管具名预设（详见 docs/kanban.md、docs/roster.md、docs/steer-schema.md 与 docs/subagent-presets.md）
nyra roster <list|show>   实时花名册：每个子 agent 一行——状态 + 已耗时 + 当前动作（只读快照，不花 token；token/费用默认不显示，详见 docs/roster.md）
nyra side-effects <list|show|record|mark|recover>   先存后做的副作用队列：执行前先落库，重启按年龄恢复、带 recovery note（详见 docs/kanban.md）
nyra heartbeat <add|list|remove|enable|disable|run|wake|check-script|seen-clear|commitments>   静默巡查：无事安静、有发现先记证据再写收件箱；重复异常指纹去重只通知一次；本地脚本预检（零 Token）与唤醒主控默认关；推断承诺须用户确认一次、过期自动失效（详见 docs/heartbeat.md）
nyra fanout <list|show|recover>   后台扇出：顶层委派立即回 handle，跑完单条回填收件箱；跑一半的进程退出后须 recover 回收（详见 docs/merge-fanout.md）
nyra team <create|list|show|add|remove|dissolve|dispatch|handover|lead|writer>   团队模式：参谋长独占入口，只拆解、分派、汇总；成员须有完整 Charter 才能接单；交接走 inbox/outbox/变更日志；对外动作一律回参谋长/人批；lead 租约 + 纪元防旧参谋长晚到指令（详见 docs/team.md）
nyra governance <policy|mandate|mode|dry-runs>   企业治理：版本化策略 + 不可变授权 + observe/auto 接单模式 + 干跑记录（详见 docs/governance.md）
nyra governance caps <set|list|show|check|assign-team|pause|resume|discard|pauses>   分层成本上限：按 Bot 设每日上限，触顶进可恢复暂停态
nyra governance audit <export|verify>   审计导出：治理审计日志导出给 SIEM（JSONL + 哈希链，可验证）
nyra governance audit export [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--source <来源>] [--actor <主体>] [--type <事件类型>] [--scope <deployment|org>] [--initiator <触发方>]   审计导出：按时间/主体/事件类型/范围/触发方过滤导出给 SIEM（详见 docs/governance.md）
nyra governance audit deployment [--all] [--json]   部署级审计：部署/升级/回滚记录（详见 docs/governance.md）
nyra governance deploy <说明> [--kind deploy|upgrade|rollback]   部署：记一笔部署级审计（部署/升级/回滚，详见 docs/governance.md）
nyra policy <list|add|remove|enable|disable|test|dry-run|status>   策略网关：CEL 风格规则表达式，执行前按规则放行/拒绝/要求审批，拒绝进证据链（详见 docs/policy.md）
nyra learn <list|scan|show|propose|approve|reject|publish|share|remove>   学习队列：候选记忆/技能草稿/agent 声明的人工审核与发布，学习永远要人批（详见 docs/learning.md）
nyra components <list|block|unblock>   生成式 UI：白名单组件（table/card/list/code/chart-bar）与每 Bot 屏蔽表（详见 docs/components.md）
nyra optimize <propose|list|show|edit|approve|reject|apply|verify|revert|loop|arms>   带人批的自优化环：只起草改指令建议，须人批才生效，三数据集 + holdout 定放行；loop 读评测报告自动起草并按 UCB 排队（详见 docs/governance.md）
nyra eval <scenarios|scorecard|benchmarks|import|benchmark|remove|probes|probe|manifest>   评测当一等公民：场景成绩单 + 外部基准集导入 + 仓内探针 + 可复现清单（只读为主，跑评测走 bun run scripts/eval.ts；详见 docs/eval.md）
nyra trust <register|list|show|evidence|promote|demote|review|check>   信任阶梯（治理）：新 agent / 新技能默认只读，攒够 N 次连续成功且零违规才升一级；每次记成功有概率被随机抽查，抽中须复核才计入；降级随时可做（详见 docs/trust-ladder.md）
nyra workflow <import|list|show|run|dry-run|resume|trial|activate|remove|verify|triggers>   声明式可复用工作流：YAML/JSON 定义 + 三种执行形态（固定图/协调者/动态）+ 审批节点 + dry-run，激活前须真实数据试跑 + 人工确认；触发器执行默认关，须显式开启（详见 docs/workflow.md）
nyra checkpoint <list|show|history|update|replay|store>   步级检查点 + 时间旅行：每步存状态快照，回到某一步改值重放后续步骤；只有 fixed 形态能重放，花钱/审批的步骤须 --yes（详见 docs/step-checkpoints.md）
nyra interrupt <list|show|respond|edit|resume>   结构化人机回环：工作流在配了 interrupt_before/after 的步骤前后停住，人回 accept/ignore/respond/edit 再原地续跑；只认 fixed 形态顶层步骤（详见 docs/interrupts.md）
nyra intervention <list|add|remove|enable|disable|on|off|log|test>   运行时消息拦截：群聊 / A2A / AG-UI 入口对方 agent 发来的消息先过拦截器，可记日志、改写、丢弃；默认只记日志，drop / rewrite 须机主显式 enable，机主消息永远不拦截（详见 docs/interventions.md）
nyra admission <log|show|who-approved|policy-history|export>   企业级准入账本：好友批准、进圈/离圈、策略变更、token 发放/吊销都记进同一本只追加账本，只记元数据与指纹，不记 token 原文（详见 docs/admission.md）
nyra middleware <status|enable|disable|set|approval|cache-clear>   类型化中间件链：chat / function / agent 三层可组合链，内置校验、重试、缓存、token 计数；默认只开校验与 token 计数，重试与缓存默认关；审批模式按工具配（详见 docs/middleware.md）
nyra delegate "<任务>" [--preset <预设名>] [--max-turns <1-12>] [--model <模型>] [--agent <成员>] [--json]   一次性委派：派一个子 agent 跑任务并打印摘要；--preset 指定具名预设（review 是只读预设），不给时按项目默认 → 用户默认 → general-purpose 解析（详见 docs/subagent-presets.md）
nyra agent <load|show|list|remove|run>   声明式 agent：一个 YAML 文件声明一个 agent（instructions + tools + workflow），load 校验并注册，run 用声明跑一轮；tools 是白名单上限、与预设交集只能收窄（详见 docs/agent-decl.md）
nyra template <list|show|builtin|import|trial|activate|run|dry-run|remove|publish|install>   业务流程模板库：流程 DSL + 连接器 + 验收标准 + 试跑数据，激活前须真实数据试跑 + 人工确认，随机器人市场分发（详见 docs/templates.md）
nyra script check <文件> [--language python|javascript|lua|php]   判定一个脚本纯不纯（白名单静态分析）：纯返回 0，不纯返回 1
nyra script preauth <list|grant|revoke> --workflow <名字>   脚本摘要预授权：激活时自动钉纯脚本摘要，内容一改授权失效；只在例行里有效（详见 docs/script-purity.md）
nyra handover contract <create|list|show|check|resolve|close>   交接契约的程序化验收（Pi Bot 借鉴第 2 条）：交付物 + 验收项 + 修正轮次上限；验收是程序核对，不调模型，不过打回、轮次用完停下等人（详见 docs/handover-contract.md）
nyra handover checkers   列出能用的 checker（验收项只能挂这些）
nyra reconciler <scan|status|enable|disable|config|settle>   卡住步骤看门狗（Pi Bot 借鉴第 3 条）：working 任务超时无进展先标出来、再按轮次上限自动重排、超限进 blocked 只等人；自动巡查默认关（详见 docs/reconciler.md）
nyra watch <add|list|show|remove|check|enable|disable|config|run-action>   变化监测例程：盯页面或文件，变了才汇报（变了什么 → 详情 → 来源）；带动作的另声明条件与动作，下载类敏感动作须人批；自动巡查默认关（详见 docs/watch.md）
nyra restore [检查点] [--mode both|files|session]   从影子快照恢复文件与会话（不带参数列出检查点，详见 docs/shadow-snapshots.md）
nyra redlines [--json]         上线红线自检：证据/权限/沙箱/成本/钩子（--json 给 CI 按 code 判定）
nyra verdict [任务] [--json]     一条结论：这次跑得值不值（红线+省钱+回忆+历史）
nyra verdict --run <ID>          单次运行打分；--recent N 看趋势（该修什么）
nyra guard [--strict]           门禁形态：red 时退出码 2（--strict 下 yellow 也拦）
nyra savings [任务] [--json]    省钱机制汇总 + 辅助模型实测节省 + 逐模型明细
nyra recall "任务" [--cross-dir]  查这个任务有哪些历史可复用（不必从零探索）
nyra features                   功能开关列表（CLI > config > 默认）
nyra tools                      工具集体检：每轮 schema 成本与裁剪建议
nyra config export|import|explain  设置导出/导入/解释（默认剔除密钥）
nyra vault <...>                凭据保险箱（加密存储，权限 0600）
nyra gmail <status|auth|search|read|send|drafts|send-draft|labels|label|mark-read|mark-unread|trash|attachment|revoke>   Gmail 原生连接器：读信 / 回复 / 代发草稿 / 草稿列表与发送草稿 / 附件 / 标签 / 已读 / 回收站
nyra shopify <auth|status|products|product|orders|order|fulfill|inventory>   Shopify 原生连接器（只读）：查商品 / 订单 / 订单履约核查 / 库存（详见 docs/connectors.md）
nyra slack <auth|status|channels|history|send|card|callback>   Slack 原生连接器：读频道 / 消息、发消息（须显式批准）、发审批卡、按钮回调回写审批桥（详见 docs/connectors.md）
nyra connector <status|list|approve|revoke|auth|install|uninstall|usage|flows|flow|bundle>   连接器目录：安装 / 一键授权 / 撤销 / 用量 / 业务流程 / 导出连接器包（详见 docs/connectors.md）
nyra mcp <server <status|enable|disable|allow-writes-on|allow-writes-off>|contract>   对外 MCP 服务开关与最小稳定契约：别的 agent 经网关 POST /mcp 调记忆与任务（默认关闭，详见 docs/mcp.md）；contract 打印 10 条命令的 nyra-contract-v1（详见 docs/agent-contract.md）
nyra peer <status|enable|disable|list|auth|ask|handoff|card|code|add|request|accept|friends|block|circle|share|grant|proposal|branch|discover|token>   对端协作：问别的 Nyra 实例、交接运行上下文、名片加好友、带 scope 可吊销的 grant、对方写操作提议、外来分支合入、公开发现与 per-peer token、名片 JWS 签名（默认关闭，详见 docs/peer.md 与 docs/peer-discovery.md）
nyra circle <create|list|show|invite|revoke|delete|bind|unbind|owner|check|bindings>   信任圈：谁能给 agent 发任务（默认全封闭，圈外消息网关直接丢弃，详见 docs/circles.md）
nyra org <create|list|show|add|remove|role|delete|check|sso|share|shared|grant-write|learnings|workspace|file-read|cross-access|catalog|tasks|task-add|violations|isolation|memory>   组织与团队 workspace：组织/成员/角色 admin/member/viewer，机主是超级管理员；共享 Bot 默认只读、租户隔离、组织内私有目录（详见 docs/orgs.md）
nyra session <create|list|show|join|join-request|join-approve|join-decline|join-list|leave|delegate|accept|complete|share|frame|record|end>   跨 agent 联合会话：多人多 agent 视频会（本地扇出模型），会内委派 + 共享任务产物（allowlist），画面默认不留存、录制须全体同意；好友进会要批、默认只读（详见 docs/sessions.md）
nyra sfu <create|rooms|status|join|leave|turn|record|close|reclaim|video>   群组语音 SFU（本地实现，选型 mediasoup）：语音房 + 成员 + TURN 凭据 + 录制全体同意门；video 是群组视频（Producer/Consumer、按需看帧、带宽自适应、10 分钟模拟；真媒体面等 mediasoup 接线，详见 docs/sfu.md 与 docs/group-video.md）
nyra meeting <create|list|join|reconnect|transcript|minutes|record|dispatch>   进外部会议：Meet/Zoom 受控浏览器进会、听字幕出纪要；进会、录制、发言都要机主批（详见 docs/meeting.md）
nyra rendezvous <register|nodes|route|status|remove|epoch>   Rendezvous 多节点路由：HRW 一致性哈希把任务 key 路由到节点（本机/局域网节点，详见 docs/mesh.md）
nyra queue <enqueue|list|show|claim|complete|fail>   队列驱动底座：幂等键入队、节点认领 + 租约、纪元防旧指令重执行（详见 docs/mesh.md）
nyra group <room|chat|plan|route|session|bot-mode>   群聊：房间与机器人、swarm 顺序发言（可组合终止条件）、群组计划引擎（步骤 worktree 隔离 + 独立验收）、Jev 路由干跑、群聊会话（机主是正式成员，轮次状态机 + 每 Bot 预算/审批独立 + @ 定向指派，详见 docs/group-chat.md 与 docs/group-plan.md）；bot-mode 开关 Bot Mode（默认开，关了群聊不跑 Bot 轮次，手机设置页有同一个开关）
nyra invite <create|list|revoke>   邀请制账本：发邀请码 / 列名额与记录 / 吊销（共 5 个名额，云端登录后端未部署、码现在不能兑现注册，详见 docs/mobile-cue.md）
nyra call <ledger|show <通话 id>|summary>   通话成本与隐私仪表：每通电话三本账（传输 / 媒体 / token），录制默认关、须全体同意，纪要进证据链（详见 docs/call-ledger.md）
nyra budget <list|show|reserve|settle|release|strict>   并发预算预留：模型调用前先预留额度、超上限不发请求；金额未知默认暂停等人工处理（详见 docs/budget.md）
nyra usage [--agent <id>] [--json]   每 Bot 用量仪表：当日/当月已花多少、每 Bot 上限是多少、到 80% 了没有（详见 docs/budget.md）
nyra agui <register|list|show|link|connect|disconnect|send|exec|accept-write|revoke-write|a2a|serve>   协议中立接入：接任意 AG-UI endpoint 当 Bot（只读先行，写操作须机主显式接受），A2A 复用名片 + 交接；serve 把 Nyra 对外暴露成 AG-UI endpoint（详见 docs/agui.md）
nyra screen <watch|activity|status|takeover|handover> <电脑 id>   只读看屏（实时画面 + 活动列表，帧指纹不记帧内容）与接管（take the wheel，须确认；接管期间 Bot 暂停、交还后从挂起点继续，全程记审计）；画面里密码/验证码/卡号自动打码（详见 docs/bot-screen.md）
nyra computer <status|grant|grants|blocklist|activity|display|require|opt-in|stop>   真机电脑操作守卫——禁碰窗口名单、可撤销授权、虚拟桌面 Xvfb、每一次动作留痕（详见 docs/computer-guard.md）
nyra browser <launch|navigate|tabs|read|click|type|shot|stop>   本机浏览器操作：Chrome/Edge 自动启动（Nyra 自己的 profile，不碰真实浏览器 profile）、打开网页、管标签页、读页面、点元素、输文字、截图（详见 docs/browser-use.md）
nyra voice <status|speak <文字>|enable-tts|disable-tts>   语音指挥：看配置与可用性、读一段文字、开关自动回读（详见 docs/voice.md）
nyra voice call <start|answer|decline|end|status|list|segment|confirm|note|notes|hooks>   实时语音通话：建通话、喂音频段落转写、可选回读（本地 whisper 优先，云端默认关；详见 docs/voice.md）
nyra voice livekit <status|enable|disable|token|call>   LiveKit 一对一语音通话：VAD→STT→LLM→TTS 级联，默认关（显式 opt-in；凭据只走环境变量；详见 docs/voice-livekit.md）
nyra video <call|signal|ice>   视频通话 + 按需视觉采样：信令 + TURN + ICE 直连传输，帧按需看（本地优先，云端默认关；详见 docs/video-call.md）
nyra phone <status|screen|pair|action|keepalive|selfcheck|stop|setup>   手机操作：读屏 + 配对 + 动作执行 + vivo 保活 + 自检（中继未配时 screen 报未连接；详见 docs/phone-operation.md）
nyra export --format docx|xlsx|pptx --from <内容 JSON> --out <路径>   成品导出：结构化内容写成可编辑的真办公文件（详见 docs/office.md）
nyra media <status|enable|disable|ingest <链接> [--out <路径>]|setup|scope ...>   媒体抓取：公开视频先取字幕、没有再本地转写（默认关，须先 nyra media enable；详见 docs/media-ingest.md）
nyra stats [--heatmap] [--json]  本月用量与每日用量热力图（--json 给机器）
nyra telemetry [status|spans|metrics|export|enable|disable|otlp]   可观测性：trace（span 落盘 + OTLP 导出）+ metrics（计数器与直方图）+ 运行事件 trace 关联（详见 docs/telemetry.md）
nyra acp <serve|status|grant|revoke-grant>   ACP 服务端：编辑器经 stdio 用 JSON-RPC 驱动 Nyra（只读先行，写操作进 peer 提议门，须机主逐条批）（详见 docs/acp.md）
nyra a2a <serve|card>   A2A 服务端：别的 agent 经 HTTP 用 JSON-RPC 2.0 调用 Nyra（只读先行，写操作进 peer 提议门，须机主逐条批）（详见 docs/a2a.md）
nyra cost --show [--json]      定价、单次上限与本月已花
nyra --plan "任务"             只读分析，生成工作目录中的 plan.md，不执行
nyra --execute-plan --approve-plan <SHA256>   执行经校验值批准的 plan.md
nyra --verify "<命令>"         任务完成后运行验证命令（退出码 0 才算验证通过）
nyra --json "任务"             单次非交互任务，输出 JSON Lines
nyra schedule <list|add|remove|run|daemon>   管理定时任务
nyra task <add|list|show|cancel|worker|approve>   管理后台任务队列
nyra review <list|show|approve|reject|apply|verify|enqueue>   审阅队列：并行线程与定时任务结果逐项批（详见 docs/review-queue.md）
nyra hitl <start|takeover|handback|cancel|status|list>   对话转人工坐席：会话转给真人、真人接手、再接回 bot；转人工期间 bot 不自动回（详见 docs/hitl.md）
nyra events <list|add|remove|enable|disable|test|poll>   事件触发任务：webhook、新邮件与设备上线触发进任务队列（详见 docs/event-triggers.md）
nyra thread <create|list|search|show|copy|prune|state|history|runs|cron-add|cron-remove|crons|archive|unarchive|remove>   远端线程操作 API：建线程、搜线程、复制接着跑、剪历史、读写状态、给线程绑 cron（详见 docs/threads.md）
nyra automation <list|show|install|remove|suggested>   自动化 bundle：一次装好整条自动化，自带建议触发器（详见 docs/automations.md）
nyra cron <incidents|policy|hold>   cron 成熟语义：漏跑补跑策略（once/skip）+ 配额 hold + 事故账 + 例行护栏（15 分钟下限、最多 20 个启用、连败 10 次自动关闭，详见 docs/cron-maturity.md）
nyra backend <list|use|status|docker|ssh|e2b>   命令后端可换：本机 / Docker / SSH / E2B 控制面 / 云端（未接线），默认本机（详见 docs/command-backends.md）
nyra mail-inbox <status|enable|disable|allowlist|set|poll>   邮件即任务入口：白名单发件人的邮件直接进任务队列，跑完回信（详见 docs/mail-inbox.md）
nyra responsibility <list|add|set|remove|enable|disable|check|pause|resume|complete|cancel|brief|show>   持续责任语义：责任对象（归属人 + 验收标准 + 升级条件 + 过期时间）与晨间简报，无事安静（详见 docs/responsibilities.md）
nyra bot telegram <start|stop|status>   Telegram 渠道（长轮询收消息、会话串行、去重配额、确定性指令；外部用户强制只读，详见 docs/bot.md）
nyra bot discord <start|stop|status>   Bot 渠道：Discord（Gateway 收消息 + REST 发消息，详见 docs/bot.md）
nyra bot slack <start|stop|status>   Bot 渠道：Slack（Socket Mode 收事件 + Web API 发消息，需 app token + bot token，详见 docs/bot.md）
nyra bot whatsapp <start|stop|status>   Bot 渠道：WhatsApp（Cloud API 发消息 + webhook 收消息，需 access token + 号码 id + 公网入口，详见 docs/bot.md）
nyra bot computer <create|list|status|sleep|wake|remove|credential|shell|sleep-due>   Bot：每 Bot 一台持久电脑（持久 workspace + 浏览器 profile + 凭证 Vault + 隔离分级，详见 docs/bot-computer.md）
nyra bot status   Bot 总览：Telegram/Discord/Slack/WhatsApp 运行态 + 电脑数量与资源
nyra channels <start|stop|status|health|bindings|explain>   常驻多渠道网关（四渠道一个进程、bindings 确定性路由、渠道会话默认进沙箱、每条入站路由进证据链，详见 docs/channels.md）
nyra bot redlines <status|list|show|tighten|loosen|set>   Bot：业务动作硬红线表——发消息/付款/删除永远须人批，转钱/交易证券永远禁做（详见 docs/business-redlines.md）
nyra reviewer <status|enable|disable|set-model|add-rule|remove-rule|list-rules|check>   独立审查层：敏感工具调用先过独立审查 agent（便宜模型、独立上下文），审查失败即拦截（详见 docs/reviewer.md）
nyra judge <status|enable|disable|set-model|set-thresholds|check|verdicts>   意向验证 judge：敏感工具调用先打风险分（0-100 + 引用证据），高分拒绝、中段转人工；verdicts 查两层验证结论账本（启发式 + judge，详见 docs/tool-judge.md）
nyra verifier <status|enable|disable|set-model|rework-on|rework-off|add-rule|remove-rule|list-rules|check>   验收者：并行产出合入前先过验收门（确定性检查 + 便宜模型复核），未通过打回重做（详见 docs/verifier.md）
nyra skills <status|enable|disable|draft|drafts|show|verify|approve|reject|archive|sweep|search|layers>   技能自沉淀：成功任务自动起草技能草稿，验证 + 人工批准后才安装，低质自动归档，每天入库有上限（详见 docs/skill-sedimentation.md）
nyra bughunt <install|status|scope|template|check>   授权漏洞挖掘技能包：范围卡 + 证伪验证 + 提交前七问 + 证据卫生，提交前核对（详见 docs/bughunt.md）
nyra market <list|show|source|install|install-team|update|uninstall|installed|publish|template>   内置机器人市场：浏览、安装、更新、发布技能包、机器人配置与业务流程模板、一个 Markdown 装一整队（静态策展仓库 + 本地客户端，详见 docs/marketplace.md）
nyra account <status|login|logout|list|revoke|link|suspend|reactivate>   用户账号登录：Google / GitHub / 邮箱 / SSO，账号身份 + 会话（详见 docs/accounts.md）
nyra cloud <status|connect|disconnect|sync|push|pull|pref|devices|set-url>   手机云端连接：账号登录后直连云端服务、跨端同步，不走局域网（详见 docs/mobile-cloud.md）
nyra sso <provider|login|route|status|scim>   企业 SSO：OIDC 身份提供方注册与登录、邮箱域名路由、组织强制 SSO、SCIM 账号开通（详见 docs/sso.md）
nyra kb <create|list|add|search|ask|remove|test|vectors>  本地知识库：外部文档（文本/Markdown/PDF/网页）收录、分块、BM25 检索 + 检索测试台；vectors 是可选本地向量检索（默认关，只走本机 Ollama，详见 docs/knowledge-vector.md）
nyra notes <attach|list|detach|search|read|new|write|tags|links>  本地笔记库（Obsidian 双向兼容）：任意文件夹都可指为笔记库，空文件夹即新建库，已有 Obsidian 库直接读，不导入、不复制；笔记就是文件夹里的纯文本 Markdown（详见 docs/notes.md）
nyra search <关键词> [--scope project|all] [--session <会话 id>] [--after <日期>] [--before <日期>] [--limit <n>] [--export <路径>] [--json]  会话全文搜索：搜自己过去的对话，按会话分组回命中消息与上文下文；不给关键词列出最近会话，--export 把会话全文导出为 Markdown（详见 docs/session-search.md）
nyra editor <serve|status|snapshot|ask|preview|apply|hosts>  编辑器插件：编辑器桥服务（VS Code / JetBrains / Zed 共用同一协议），快照带光标选区与诊断进模型上下文，diff 预览不动磁盘、应用须显式确认（详见 docs/editor-plugins.md）
nyra knowledge test <库名> --file <问题文件> [--top-k N] [--min-score X] [--json]  检索测试台：批量典型问题看召回片段与分数，调参对比（详见 docs/knowledge.md）
nyra plugin <list|search|install|uninstall|enable|disable|verify|audit|pin|unpin>  插件市场（最小版：技能包，只装带来源、可审计的插件）
nyra hooks list                列出已安装的钩子（~/.nyra/hooks/<事件>.d/ 下的脚本，详见 docs/hooks.md）
nyra status                    诊断清单：损坏的配置、不可用沙箱、被忽略的权限设置、永不匹配的 hook matcher（只读，详见 docs/status.md）
nyra creator "<一句话需求>" [--yes]   创造模式：一句话搓出插件（先验证、经确认才安装）
nyra memory <export|export-prompt|import|local|import-zip|search|forget|remember|entries|entry|update|rejections|recall|extract|review|facts|tidy|changes|undo|meaning|meaning-index>  记忆交换与检索/删除；remember/entries/entry/update/rejections 走记忆证据门（写记忆须附用户原话依据，详见 docs/memory.md）；remember/entries 支持 --org 组织记忆；recall 是主动记忆开关与试跑（默认关，详见 docs/memory.md）；extract/review 是对话里自动提炼候选记忆、进库前人工确认（详见 docs/memory.md）；facts 是语义事实的查看与过期清扫（确认进库的记忆的原子化视图，带时间戳与有效期）；tidy/changes/undo 是记忆整理与撤回（只合并重复，默认只拟清单，详见 docs/memory.md）；meaning/meaning-index 是可选本地向量召回（默认关，只走本机 Ollama，不发出去，详见 docs/memory.md）
nyra soul <show|status|list|init|add|remove|enable|disable|edit|export|import>  Soul 身份层：每 agent 的身份与 Tenets（不变量进规则层、代码拦截；Charter 角色契约见 nyra soul charter <set|show|clear>，详见 docs/soul.md 与 docs/team.md）
nyra style <learn|show|list|delete|export|import>  分应用文风学习（详见 docs/style.md）
nyra doctor [--provider 名字] [--deep]  中文自检：运行时、配置文件、配置目录、Key、网络、磁盘、写权限、密码箱权限；--deep 追加免疫体检（大脑自检，不合格的进隔离区，详见 docs/immune.md）
nyra dream <status|enable|disable|set|run|todo|habits>  夜间做梦代谢：每夜提炼记忆候选、剪掉重复与过期、写小结进晨间简报（默认关，详见 docs/dream.md）；todo 是待办（记一条、看、标记办完），habits 是习惯识别与建议卡片（只用运行记录与活动账本，不看屏幕）
nyra router <status|test>  本地小路由：零 token 意图分类（不调模型），status 看开关与权重，test 干跑一条消息（默认关，详见 docs/local-router.md）
nyra proactivity <status|set|check|expect|expect-list|expect-arrived|expect-drop|devices>  主动提醒：档位（off/low/default/high，默认 default）+ 静默时段（默认 22:00–08:00）+ 预期回复追踪 + 设备上线触发；静默时段内不打扰，无事只留 [quiet] 一行（详见 docs/proactivity.md）
nyra calendar <add|list|remove|import|check>  日历事件（会前提醒的输入）：手动加或从 .ics 导入；事件只从这里来，Nyra 读不到 Google/Outlook 日程（详见 docs/calendar.md）
nyra models [list|show <模型名>|refresh|fallback|rows|handoff|preset|health]   查模型上下文窗口、刷新模型数据、看备用链与本月切换统计、列四条模型行、查限流接力摘要、设降级预设与看故障账本（见 docs/model-catalog.md）
nyra setup                     首次启动向导
nyra init [--name 名字] [--role researcher|assistant|shopkeeper|custom] [--work 干什么活] [--persona 风格] [--redline 红线] [--agent default] [--yes] [--force]   对话式入职：三个问题（叫什么、干什么活、什么风格/红线）→ 生成 Soul + 按角色预装技能包 + 配置清单确认后生效，确认后发就绪简报（详见 docs/onboarding.md）
nyra templates <list|show <角色>|apply <角色>|export <角色> <文件>|import <文件>>   一键角色模板：研究员 / 助理 / 店小二（Soul + 技能包 + 权限规则的打包文件，可导出成本地文件分享；导入先验后装；与 nyra template 业务流程模板不同，详见 docs/onboarding.md）
nyra wake                      唤醒：重发一次就绪简报（我是谁、我会什么、我的红线、本次 0 token），走终端 + 机主收件箱
nyra --example [文件]          本地示例任务（不调模型、不花钱）
nyra ui                        网页界面（本地网页，含模式切换与创造模式）
nyra permissions ...           Poppy 站点授权意向（本地账本，只记录不授权）
nyra eigenflux ...             EigenFlux 接入检测与本地网络限制

模型兜底默认关闭（只用户开启、只切允许列表内服务商）。
界面语言：--lang zh|en（或 NYRA_LANG、config.json 的 language、系统语言；REPL 里 /lang 切换）。`;

export const USAGE_EN = `Nyra ${VERSION} (Node runtime)

Usage:
nyra "task" [--provider name] [--mode readonly|auto|full|creator]   run one task
nyra "task" [--quiet]   quiet output: show only the final answer and errors
nyra "task" --image <image path> [--image ...] [--video <video path or URL>]   run with images/video (PNG/JPEG/WebP/GIF; video is sampled into frames; model must support vision, see docs/vision.md)
nyra --voice <audio path> ["task"]   voice command: transcribe first, then run it as the task (wav/mp3/m4a/ogg/flac; local whisper.cpp first, cloud STT fallback, see docs/voice.md)
nyra "task" --speak   read the result aloud after the run (off by default; only the first 500 chars)
nyra voice <status|speak <text>|enable-tts|disable-tts>   voice: show config and availability, speak a text, toggle auto readback (see docs/voice.md)
nyra voice call <start|answer|decline|end|status|list|segment|confirm|note|notes|hooks>   live voice call: start a call, feed audio segments to transcribe, optional readback (local whisper.cpp first, cloud off by default; see docs/voice.md)
nyra voice livekit <status|enable|disable|token|call>   LiveKit 1:1 voice call: VAD→STT→LLM→TTS cascade, off by default (explicit opt-in; credentials via env vars only; see docs/voice-livekit.md)
nyra voice bridge <mint|verify|revoke|list>   Voice bridge short-lived credentials: issue expiring, least-privilege, revocable voice credentials for a phone (the phone never stores a long-lived key; see docs/voice-bridge.md)
nyra video <call|signal|ice>   video call + on-demand frame sampling: signaling + TURN + ICE direct transport, frames seen on demand (local first, cloud off by default; see docs/video-call.md)
nyra phone <status|screen|pair|action|keepalive|selfcheck|stop|setup>   phone operation: screen read + pairing + action run + vivo keep-alive + self-check (screen reports not connected until the relay is set up; see docs/phone-operation.md)
nyra hub <status|devices|register|task|send|result|approve|card|remote|relay|connect>   cross-device hub: device registration + task envelope + approval back to the asking device + @device assignment + Remote control switch + WebSocket relay transport (loopback/LAN; see docs/hub.md)
nyra mode <status|ask|autonomous>   named mode switch: ask (default) / autonomous (explicit opt-in; spending, outbound sends and destructive changes still ask first, see docs/mode.md)
nyra runs <list|show <run id>>   run step replay: which tool each step used, success/failure, elapsed time (read-only, see docs/mode.md)
--max-cost <USD>   per-run spend cap (hard stop when exceeded)
nyra [--verbose]                                         interactive mode (quiet by default; --verbose shows execution details)
nyra --help                    show help (no key, no network)
nyra --version                 show version
nyra --lang zh|en              UI language (also NYRA_LANG, config "language", system locale; /lang in the REPL)
nyra --list-providers          list providers (built-in presets + custom)
nyra --list-models [--provider name]   list known models for a provider
nyra --list-profiles           list configured provider profiles
nyra --list-skills             list loaded skills
nyra --list-sessions           list past sessions
nyra --list-mcp                list configured MCP servers and presets
nyra ui [--host 127.0.0.1] [--port 8765] [--pair] [--open]   start the gateway web UI
nyra ui --print-url-json --exit-on-stdin-close   desktop shell mode: one JSON line on stdout, exits when stdin closes
nyra gw <sessions|send|view|approve|rewind|info|clients|presence|presence-heartbeat|schedule|mode-requests|mode-confirm>   talk to a running gateway as a client (clients: which clients recently sent rounds; presence: whether desktop is active and mobile push is on; presence-heartbeat: send one heartbeat)
nyra update-check   check for a new version once (off by default: enable update checks in settings first, otherwise no network)
nyra --compact <session id>    compact a session and exit
REPL: /context shows context usage; /compact focus <keyword> compacts around a topic (see docs/context.md)
nyra --resume <session id>     continue a session
nyra --resume-run <run id>     resume a run from its record
nyra evidence verify <run id>  independently re-check a run's evidence chain (see docs/evidence.md)
nyra timeline <run id> [--verbose] [--json] [--out <path>]   rebuild one multi-agent run as a timeline (read-only replay, no re-execution, see docs/timeline.md)
nyra replay <run id> [--verbose]   replay one run step by step, grouped by turn (read-only, no re-execution)
nyra regression <list|precipitate --run <run id>|remove <case id>|status <case id> <open|verified|retired>>   regression case library: precipitate failed steps of a run into cases (metadata only, no model calls, no auto re-run, see docs/regression.md)
nyra contract <create|list|show|activate|attach|verify|mark-item|remove|stats>   delivery contract: set acceptance criteria at intake (deliverables + checklist), score item by item after the run; accepted only when all pass (see docs/delivery-contract.md)
nyra golden <add|list|show|remove|run|rescore>   Golden test set: fixed inputs + expected outputs + expected tool trajectories, scored on result and trajectory (see docs/delivery-contract.md)
nyra "<task>" --contract <contract id>   attach an activated delivery contract to this run; item scores go into the run report
nyra kanban <create|list|show|start|fail|review|decide|verify|done|reset|remove|tick|sweep>   durable task board: tasks are ledger rows, crash-safe, circuit-breaker to blocked, completion needs verification evidence (see docs/kanban.md)
nyra goal <create|list|show|add-item|start-item|verify-item|complete|pause|resume|cancel|instruct|link|split>   long goal object: goal statement + live checklist + per-item verification, all must pass before completion; mid-course instructions don't lose the goal, pause/resume/cancel supported (see docs/goal-object.md)
nyra subagent <list|show|register|heartbeat|sweep|resume|suspend|stop|confirm-stopped|cancel-stop|steer|preset>   crash resume: persistent sub-agent rows + heartbeat checkpoints + boot sweep + verify-before-resume + per-child stop + per-child steer; preset manages named presets (see docs/kanban.md, docs/roster.md, docs/steer-schema.md and docs/subagent-presets.md)
nyra roster <list|show>   live roster: one line per sub-agent — status + elapsed + current action (read-only snapshot, no tokens spent; token/cost hidden by default, see docs/roster.md)
nyra side-effects <list|show|record|mark|recover>   store-before-do side-effect queue: recorded before execution, recovered oldest-first with a recovery note (see docs/kanban.md)
nyra heartbeat <add|list|remove|enable|disable|run|wake|check-script|seen-clear|commitments>   silent patrol: quiet when nothing is wrong, findings go to evidence first then inbox; repeat anomalies are fingerprinted and notified once; local script pre-checks (zero-token) and supervisor wake are off by default; inferred commitments need one user confirmation and auto-expire (see docs/heartbeat.md)
nyra fanout <list|show|recover>   background fan-out: top-level delegation returns a handle immediately, results backfill the inbox as one message; half-run fan-outs need recover after the process exits (see docs/merge-fanout.md)
nyra team <create|list|show|add|remove|dissolve|dispatch|handover|lead|writer>   team mode: the chief is the single entry point — splits, dispatches and summarizes only; members need a complete Charter to take work; handovers go through inbox/outbox/change log; outbound actions always go back to the chief / a human for approval; lead lease + epoch guards against stale chief instructions (see docs/team.md)
nyra governance <policy|mandate|mode|dry-runs>   enterprise governance: versioned policy + immutable mandates + observe/auto intake modes + dry-run ledger (see docs/governance.md)
nyra governance caps <set|list|show|check|assign-team|pause|resume|discard|pauses>   tiered cost caps: daily USD/token limits per Bot, over-cap tasks pause recoverably
nyra governance audit <export|verify>   audit export: governance audit logs to SIEM (JSONL + hash chain, verifiable)
nyra governance audit export [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--source <source>] [--actor <actor>] [--type <event type>] [--scope <deployment|org>] [--initiator <initiator>]   audit export: filter by time / actor / event type / scope / initiator and export to SIEM (see docs/governance.md)
nyra governance audit deployment [--all] [--json]   deployment audit: deploy / upgrade / rollback records (see docs/governance.md)
nyra governance deploy <note> [--kind deploy|upgrade|rollback]   deploy: record one deployment audit entry (deploy / upgrade / rollback, see docs/governance.md)
nyra policy <list|add|remove|enable|disable|test|dry-run|status>   policy gateway: CEL-style rule expressions, allow / deny / require approval before a tool runs, denials go to the evidence chain (see docs/policy.md)
nyra learn <list|scan|show|propose|approve|reject|publish|share|remove>   learning queue: human review and publishing of candidate memories / skill drafts / agent declarations, learning always needs a human to approve (see docs/learning.md)
nyra components <list|block|unblock>   generative UI: allowlisted components (table/card/list/code/chart-bar) and the per-Bot blocklist (see docs/components.md)
nyra optimize <propose|list|show|edit|approve|reject|apply|verify|revert|loop|arms>   human-approved self-optimization loop: drafts instruction changes only, needs approval to apply, three datasets + holdout decide release; loop reads an eval report, auto-drafts and ranks by UCB (see docs/governance.md)
nyra eval <scenarios|scorecard|benchmarks|import|benchmark|remove|probes|probe|manifest>   eval as a first-class citizen: scenario scorecards + external benchmark import + in-repo probes + reproducibility manifest (mostly read-only; run evals with bun run scripts/eval.ts; see docs/eval.md)
nyra trust <register|list|show|evidence|promote|demote|review|check>   trust ladder (governance): new agents / skills start read-only, earn one level per N consecutive successes with zero violations; each recorded success may be randomly spot-checked and only counts after review; demotion any time (see docs/trust-ladder.md)
nyra workflow <import|list|show|run|dry-run|resume|trial|activate|remove|verify|triggers>   declarative reusable workflows: YAML/JSON definitions + three execution modes (fixed graph / coordinator / dynamic) + approval nodes + dry-run; activation needs a real-data trial run + human confirmation; trigger execution is off by default and needs an explicit opt-in (see docs/workflow.md)
nyra checkpoint <list|show|history|update|replay|store>   step checkpoints + time travel: per-step state snapshots, edit a step and replay the steps after it; only fixed mode supports replay, model/approval steps need --yes (see docs/step-checkpoints.md)
nyra interrupt <list|show|respond|edit|resume>   structured human-in-the-loop: a workflow pauses before/after steps that carry interrupt_before/after; a human answers accept/ignore/respond/edit and resumes in place; only fixed-mode top-level steps (see docs/interrupts.md)
nyra intervention <list|add|remove|enable|disable|on|off|log|test>   runtime message interception: messages from other agents entering via group chat / A2A / AG-UI pass an interceptor first; log, rewrite or drop; log-only by default, drop / rewrite need the owner to enable them explicitly, owner messages are never intercepted (see docs/interventions.md)
nyra admission <log|show|who-approved|policy-history|export>   enterprise admission ledger: friend approvals, circle join/leave, policy changes and token issue/revoke all go into one append-only ledger; metadata and fingerprints only, no token plaintext (see docs/admission.md)
nyra middleware <status|enable|disable|set|approval|cache-clear>   typed middleware chain: composable chat / function / agent layers with validation, retry, caching and token counting; only validation and token counting are on by default, retry and caching are off; per-tool approval modes (see docs/middleware.md)
nyra delegate "<task>" [--preset <preset>] [--max-turns <1-12>] [--model <model>] [--agent <member>] [--json]   one-off delegation: run a sub-agent on a task and print the summary; --preset picks a named preset (review is read-only), otherwise resolved as project default, then user default, then general-purpose (see docs/subagent-presets.md)
nyra agent <load|show|list|remove|run>   declarative agents: one YAML file declares one agent (instructions + tools + workflow); load validates and registers it, run runs one round with it; tools are an allowlist cap, intersecting with a preset can only narrow it (see docs/agent-decl.md)
nyra template <list|show|builtin|import|trial|activate|run|dry-run|remove|publish|install>   business process template library: workflow DSL + connectors + acceptance criteria + trial data, distributed through the robot market; activation needs a real-data trial run + human confirmation (see docs/templates.md)
nyra script check <file> [--language python|javascript|lua|php]   judge whether a script is pure (allowlist static analysis): exit 0 if pure, 1 if not
nyra script preauth <list|grant|revoke> --workflow <name>   script digest pre-authorization: pure script digests are pinned at activation, a changed script voids the grant; routine-only (see docs/script-purity.md)
nyra handover contract <create|list|show|check|resolve|close>   programmatic acceptance of handover contracts (Pi Bot idea 2): deliverables + checks + a fix-round cap; acceptance is a deterministic program check, not a model call — a failed check sends the work back, out of rounds stops for a human (see docs/handover-contract.md)
nyra handover checkers   list the checkers an acceptance item may use
nyra reconciler <scan|status|enable|disable|config|settle>   stuck-step watchdog (Pi Bot idea 3): a working task idle past the threshold is flagged, then auto-requeued up to a cap, then blocked for a human; automatic patrol is off by default (see docs/reconciler.md)
nyra watch <add|list|show|remove|check|enable|disable|config|run-action>   change-watch routine: watch a page or a file, report only when it changes (what changed, details, source); actions need a separate condition and action, downloads need a human yes; automatic patrol is off by default (see docs/watch.md)
nyra restore [checkpoint] [--mode both|files|session]   restore files and session from a shadow snapshot (no argument lists checkpoints, see docs/shadow-snapshots.md)
nyra redlines [--json]         production redlines: evidence/permissions/sandbox/cost/hooks (--json for CI)
nyra verdict [task] [--json]   one conclusion: is this run worth it
nyra verdict --run <id>        score one run; --recent N: trend over the last N runs
nyra guard [--strict]          gate: exit 2 when verdict is red (yellow too with --strict)
nyra savings [task] [--json]   what is saving tokens + measured aux-model savings
nyra recall "task" [--cross-dir]   which past runs are reusable for this task
nyra features                  feature switches (CLI > config > default)
nyra tools                     tool-pool health: per-turn schema cost and trim advice
nyra config export|import|explain  settings export/import/explain (secrets stripped)
nyra vault <...>               credential vault (encrypted at rest, mode 0600)
nyra gmail <status|auth|search|read|send|drafts|send-draft|labels|label|mark-read|mark-unread|trash|attachment|revoke>   native Gmail connector: read / reply / draft / list and send drafts / attachments / labels / read-state / trash
nyra shopify <auth|status|products|product|orders|order|fulfill|inventory>   native Shopify connector (read-only): products / orders / order fulfillment check / inventory (see docs/connectors.md)
nyra slack <auth|status|channels|history|send|card|callback>   native Slack connector: read channels / messages, send messages (explicit approval required), post approval cards, button callbacks resolve approvals (see docs/connectors.md)
nyra connector <status|list|approve|revoke|auth|install|uninstall|usage|flows|flow|bundle>   connector directory: install / one-click auth / revoke / usage / business flows / export connector bundle (see docs/connectors.md)
nyra mcp <server <status|enable|disable|allow-writes-on|allow-writes-off>|contract>   external MCP server switch and minimal stable contract: other agents call Nyra memory and tasks via gateway POST /mcp (off by default, see docs/mcp.md); contract prints the 10 commands of nyra-contract-v1 (see docs/agent-contract.md)
nyra peer <status|enable|disable|list|auth|ask|handoff|card|code|add|request|accept|friends|block|circle|share|grant|proposal|branch|discover|token>   peer collaboration: ask another Nyra instance, hand off run context, agent card and friends, scoped revocable grants, peer write proposals, foreign branch merges, public discovery with per-peer tokens, agent card JWS signatures (off by default, see docs/peer.md and docs/peer-discovery.md)
nyra circle <create|list|show|invite|revoke|delete|bind|unbind|owner|check|bindings>   trust circles: who may send tasks to the agent (closed by default, out-of-circle messages are dropped at the gateway, see docs/circles.md)
nyra org <create|list|show|add|remove|role|delete|check|sso|share|shared|grant-write|learnings|workspace|file-read|cross-access|catalog|tasks|task-add|violations|isolation|memory>   orgs and team workspaces: orgs / members / roles admin/member/viewer, the owner is super-admin; shared Bots read-only by default, tenant isolation, org-private catalog (see docs/orgs.md)
nyra session <create|list|show|join|join-request|join-approve|join-decline|join-list|leave|delegate|accept|complete|share|frame|record|end>   cross-agent joint sessions: multi-person multi-agent video meetings (local fanout model), in-session delegation + shared task products (allowlist), frames not retained by default, recording needs everyone's consent; friends join only after approval, read-only by default (see docs/sessions.md)
nyra sfu <create|rooms|status|join|leave|turn|record|close|reclaim|video>   group voice SFU (local implementation, mediasoup selected): voice rooms + members + TURN credentials + all-consent recording gate; video is group video (Producer/Consumer, watch-on-demand, adaptive bandwidth, 10-minute simulation; real media plane waits for mediasoup wiring, see docs/sfu.md and docs/group-video.md)
nyra meeting <create|list|join|reconnect|transcript|minutes|record|dispatch>   join external meetings: controlled-browser join for Meet/Zoom, listen to captions and build minutes; joining, recording and speaking all need the owner's approval (see docs/meeting.md)
nyra rendezvous <register|nodes|route|status|remove|epoch>   Rendezvous multi-node routing: HRW consistent hashing routes a task key to a node (local/LAN nodes only, see docs/mesh.md)
nyra queue <enqueue|list|show|claim|complete|fail>   queue-driven base: idempotent enqueue, node claim + lease, epoch guard against stale re-execution (see docs/mesh.md)
nyra group <room|chat|plan|route|session|bot-mode>   group chat: rooms and bots, swarm turn-taking (composable stop conditions), group plan engine (per-step worktree isolation + independent acceptance), Jev route dry-run, group sessions (owner is a member, turn state machine + per-bot budget/approval + @ assignment, see docs/group-chat.md and docs/group-plan.md); bot-mode toggles Bot Mode (on by default; off stops bot turns in group chats, same switch lives in the mobile settings page)
nyra invite <create|list|revoke>   invite ledger: issue invite codes / list quota and records / revoke (5 slots in total; the cloud login backend is not deployed yet, so codes cannot be redeemed, see docs/mobile-cue.md)
nyra call <ledger|show <call id>|summary>   call cost and privacy dashboard: three books per call (transport / media / tokens), recording off by default and needs everyone's consent, minutes go into the evidence chain (see docs/call-ledger.md)
nyra budget <list|show|reserve|settle|release|strict>   concurrent budget reservation: reserve budget before a model call, over-limit calls are not sent; unknown amounts pause by default until a human handles them (see docs/budget.md)
nyra usage [--agent <id>] [--json]   per-Bot usage dashboard: how much each Bot spent today / this month, its caps, and whether it hit the 80% warning (see docs/budget.md)
nyra agui <register|list|show|link|connect|disconnect|send|exec|accept-write|revoke-write|a2a|serve>   protocol-neutral access: attach any AG-UI endpoint as a Bot (read-only first, writes need the owner's explicit acceptance), A2A reuses peer cards + handoff; serve exposes Nyra as an AG-UI endpoint (see docs/agui.md)
nyra screen <watch|activity|status|takeover|handover> <computer id>   read-only screen watch (live frame + activity list, frame fingerprint without frame content) and takeover (take the wheel, needs confirmation; the Bot pauses during takeover and resumes from where it stopped, fully audited); passwords / verification codes / card numbers are masked automatically (see docs/bot-screen.md)
nyra computer <status|grant|grants|blocklist|activity|display|require|opt-in|stop>   guard for real-computer operation — blocked-window list, revocable grants, Xvfb virtual display, every action audited (see docs/computer-guard.md)
nyra browser <launch|navigate|tabs|read|click|type|shot|stop>   local browser operation: auto-launch Chrome/Edge (Nyra's own profile, never your real browser profile), open pages, manage tabs, read pages, click elements, type text, screenshot (see docs/browser-use.md)
nyra voice <status|speak <text>|enable-tts|disable-tts>   voice commands: show config and availability, speak a text, toggle auto readback (see docs/voice.md)
nyra voice call <start|answer|decline|end|status|list|segment|confirm|note|notes|hooks>   live voice call: start a call, feed audio segments to transcribe, optional readback (local whisper.cpp first, cloud off by default; see docs/voice.md)
nyra voice livekit <status|enable|disable|token|call>   LiveKit 1:1 voice call: VAD→STT→LLM→TTS cascade, off by default (explicit opt-in; credentials via env vars only; see docs/voice-livekit.md)
nyra voice bridge <mint|verify|revoke|list>   Voice bridge short-lived credentials: issue expiring, least-privilege, revocable voice credentials for a phone (the phone never stores a long-lived key; see docs/voice-bridge.md)
nyra video <call|signal|ice>   video call + on-demand frame sampling: signaling + TURN + ICE direct transport, frames seen on demand (local first, cloud off by default; see docs/video-call.md)
nyra phone <status|screen|pair|action|keepalive|selfcheck|stop|setup>   phone operation: screen read + pairing + action run + vivo keep-alive + self-check (screen reports not connected until the relay is set up; see docs/phone-operation.md)
nyra export --format docx|xlsx|pptx --from <content JSON> --out <path>   export a finished office file from structured content (see docs/office.md)
nyra media <status|enable|disable|ingest <url> [--out <path>]|setup|scope ...>   media ingest: public videos, subtitles first, local transcription fallback (off by default, run nyra media enable first; see docs/media-ingest.md)
nyra stats [--heatmap]         this month's usage and the daily usage heatmap (see docs/cost.md)
nyra telemetry [status|spans|metrics|export|enable|disable|otlp]   observability: traces (spans on disk + OTLP export) + metrics (counters and histograms) + run-event trace correlation (see docs/telemetry.md)
nyra acp <serve|status|grant|revoke-grant>   ACP server: editors drive Nyra over stdio JSON-RPC (read-only first, writes go to the peer proposal gate for owner approval) (see docs/acp.md)
nyra a2a <serve|card>   A2A server: other agents call Nyra over HTTP JSON-RPC 2.0 (read-only first, writes go to the peer proposal gate for owner approval) (see docs/a2a.md)
nyra cost --show               pricing, per-run cap and spent this month
nyra verdict [task]            one conclusion: is this run worth it (redlines + savings + recall + history)
nyra verdict --run <id>         score one run; --recent N: trend over the last N runs; --json: machine-readable
nyra guard [--strict]          gate: exit 2 when verdict is red (yellow too with --strict)
nyra --plan "task"             read-only analysis; writes plan.md in the workdir, runs nothing
nyra --execute-plan --approve-plan <SHA256>   run a plan.md approved by its checksum
nyra --verify "<command>"      run a verify command after the task (exit code 0 = verified)
nyra --json "task"             one non-interactive task, JSON Lines output
nyra schedule <list|add|remove|run|daemon>   manage scheduled tasks
nyra task <add|list|show|cancel|worker|approve>   manage the background task queue
nyra review <list|show|approve|reject|apply|verify|enqueue>   review queue: approve parallel threads and scheduled-task results one by one (see docs/review-queue.md)
nyra hitl <start|takeover|handback|cancel|status|list>   human handoff: hand a conversation to a human, take over, hand back to the bot; the bot stays silent while handed off (see docs/hitl.md)
nyra events <list|add|remove|enable|disable|test|poll>   event-triggered tasks: webhooks, new mail and device-online enqueue tasks (see docs/event-triggers.md)
nyra thread <create|list|search|show|copy|prune|state|history|runs|cron-add|cron-remove|crons|archive|unarchive|remove>   remote thread operations API: create/search/copy/prune threads, read/write state, bind crons to a thread (see docs/threads.md)
nyra automation <list|show|install|remove|suggested>   automation bundles: install a whole automation at once, with suggested triggers included (see docs/automations.md)
nyra cron <incidents|policy|hold>   cron maturity: missed-run catch-up policy (once/skip) + quota hold + incident ledger + routine guardrails (15-minute floor, max 20 enabled, auto-disable after 10 consecutive failures, see docs/cron-maturity.md)
nyra backend <list|use|status|docker|ssh|e2b>   swappable command backends: local / Docker / SSH / E2B control plane / cloud (not wired), local by default (see docs/command-backends.md)
nyra mail-inbox <status|enable|disable|allowlist|set|poll>   mail as task entry: allowlisted senders' mail enqueues tasks, results mailed back (see docs/mail-inbox.md)
nyra responsibility <list|add|set|remove|enable|disable|check|pause|resume|complete|cancel|brief|show>   standing responsibilities: responsibility objects (owner + acceptance criteria + escalation conditions + expiry) and the morning briefing, quiet when nothing is wrong (see docs/responsibilities.md)
nyra bot telegram <start|stop|status>   Telegram channel (long polling, per-session serial queue, dedup + quotas, deterministic commands; external users forced read-only, see docs/bot.md)
nyra bot discord <start|stop|status>   bot channel: Discord (Gateway receive + REST send, see docs/bot.md)
nyra bot slack <start|stop|status>   bot channel: Slack (Socket Mode receive + Web API send, needs app token + bot token, see docs/bot.md)
nyra bot whatsapp <start|stop|status>   bot channel: WhatsApp (Cloud API send + webhook receive, needs access token + phone number id + public entry, see docs/bot.md)
nyra bot computer <create|list|status|sleep|wake|remove|credential|shell|sleep-due>   bot: one persistent computer per Bot (persistent workspace + browser profile + credential vault + isolation tiers, see docs/bot-computer.md)
nyra bot status   bot overview: Telegram/Discord/Slack/WhatsApp state + computer count and resources
nyra channels <start|stop|status|health|bindings|explain>   persistent multi-channel gateway (four channels in one process, bindings-based deterministic routing, channel sessions sandboxed by default, every inbound route in the evidence chain, see docs/channels.md)
nyra bot redlines <status|list|show|tighten|loosen|set>   bot: business-action hard redlines — sending messages / payments / deletions always need approval, moving money / trading securities are always forbidden (see docs/business-redlines.md)
nyra reviewer <status|enable|disable|set-model|add-rule|remove-rule|list-rules|check>   independent review layer: sensitive tool calls go through an independent reviewer agent first (cheap model, independent context); review failure blocks (see docs/reviewer.md)
nyra judge <status|enable|disable|set-model|set-thresholds|check|verdicts>   intent-validation judge: sensitive tool calls get a risk score first (0-100 plus cited evidence); high scores are refused, middle scores go to a human; verdicts lists the two-layer verdict ledger (heuristic + judge, see docs/tool-judge.md)
nyra verifier <status|enable|disable|set-model|rework-on|rework-off|add-rule|remove-rule|list-rules|check>   verifier: parallel output passes an acceptance gate before merging (deterministic checks + cheap-model review); failures are sent back for rework (see docs/verifier.md)
nyra skills <status|enable|disable|draft|drafts|show|verify|approve|reject|archive|sweep|search|layers>   skill sedimentation: successful runs auto-draft skill drafts, installed only after verification + your approval, low-quality ones auto-archived, daily admission cap (see docs/skill-sedimentation.md)
nyra bughunt <install|status|scope|template|check>   authorized bug-hunting skill pack: scope card + falsification + pre-submit seven questions + evidence hygiene, pre-submit gate (see docs/bughunt.md)
nyra market <list|show|source|install|install-team|update|uninstall|installed|publish|template>   built-in bot marketplace: browse, install, update and publish skill packs, bot configs and business process templates, install a whole team from one Markdown file (static curated repo + local client, see docs/marketplace.md)
nyra account <status|login|logout|list|revoke|link|suspend|reactivate>   user account login: Google / GitHub / email / SSO, account identity + sessions (see docs/accounts.md)
nyra cloud <status|connect|disconnect|sync|push|pull|pref|devices|set-url>   mobile cloud link: after account login, connect straight to the cloud service and sync across devices, no local network needed (see docs/mobile-cloud.md)
nyra sso <provider|login|route|status|scim>   enterprise SSO: OIDC identity provider registration and login, email domain routing, org-enforced SSO, SCIM provisioning (see docs/sso.md)
nyra kb <create|list|add|search|ask|remove|test|vectors>  local knowledge base: ingest external docs (text/Markdown/PDF/web pages), chunk, BM25 search + retrieval test bench; vectors is optional local vector retrieval (off by default, local Ollama only, see docs/knowledge-vector.md)
nyra notes <attach|list|detach|search|read|new|write|tags|links>  local notes library (Obsidian-compatible both ways): any folder can be a notes library, an empty folder starts a new one, an existing Obsidian vault is read as-is, nothing imported or copied; notes are plain Markdown files in that folder (see docs/notes.md)
nyra search <keywords> [--scope project|all] [--session <session id>] [--after <date>] [--before <date>] [--limit <n>] [--export <path>] [--json]  session full-text search: search your past conversations, grouped by session with matching messages and context; without keywords lists recent sessions, --export dumps a session to Markdown (see docs/session-search.md)
nyra editor <serve|status|snapshot|ask|preview|apply|hosts>  editor plugins: editor bridge service (VS Code / JetBrains / Zed share one protocol), snapshots carry cursor, selection and diagnostics into model context, diff previews never touch disk, applying needs explicit confirmation (see docs/editor-plugins.md)
nyra knowledge test <base> --file <questions file> [--top-k N] [--min-score X] [--json]  retrieval test bench: run a batch of typical questions, see recalled snippets and scores, compare params (see docs/knowledge.md)
nyra plugin <list|search|install|uninstall|enable|disable|verify|audit|pin|unpin>  plugin market (skill packs with source, auditable)
nyra hooks list                list installed hooks (~/.nyra/hooks/<event>.d/, see docs/hooks.md)
nyra status                    diagnose broken configs, unavailable sandbox, ignored permission rules, never-matching hook matchers (read-only, see docs/status.md)
nyra creator "<one-line idea>" [--yes]   creator mode: build a plugin from one sentence (verified, installed only after you confirm)
nyra memory <export|export-prompt|import|local|import-zip|search|forget|remember|entries|entry|update|rejections|recall|extract|review|facts|tidy|changes|undo|meaning|meaning-index>  memory exchange, search and forget; remember/entries/entry/update/rejections go through the memory evidence gate (writes need verbatim user quotes, see docs/memory.md); remember/entries support --org org memory; recall is the active-memory switch and dry run (off by default, see docs/memory.md); extract/review auto-extracts candidate memories from a conversation and confirms them before they enter the store (see docs/memory.md); facts lists and expires semantic facts (the atomized view of confirmed memories, with timestamps and validity periods); tidy/changes/undo is memory tidying and undo (merges duplicates only, dry-run by default, see docs/memory.md); meaning/meaning-index is optional local vector recall (off by default, local Ollama only, nothing leaves the machine, see docs/memory.md)
nyra soul <show|status|list|init|add|remove|enable|disable|edit|export|import>  Soul identity layer: per-agent identity and Tenets (invariants compile into the rule layer and are enforced by code; role Charter via nyra soul charter <set|show|clear>, see docs/soul.md and docs/team.md)
nyra style <learn|show|list|delete|export|import>  per-channel writing style profiles (see docs/style.md)
nyra doctor [--provider name] [--deep]  self-check: runtime, config, home dir, key, network, disk, write access, vault permissions; --deep adds the immune check (self-check of the brain, failures go to quarantine, see docs/immune.md)
nyra dream <status|enable|disable|set|run|todo|habits>  nightly dream metabolism: extract memory candidates, prune duplicates and stale ones, write a summary into the morning briefing (off by default, see docs/dream.md); todo manages todos (add, list, mark done), habits shows recognized habits and suggestion cards (run records and activity ledger only, no screen observation)
nyra router <status|test>  local tiny router: zero-token intent classification (no model calls); status shows switch and weights, test dry-runs one message (off by default, see docs/local-router.md)
nyra proactivity <status|set|check|expect|expect-list|expect-arrived|expect-drop|devices>  proactivity: level (off/low/default/high, default is default) + quiet hours (default 22:00-08:00) + expected-reply tracking + device-online triggers; no disturbance during quiet hours, nothing to report folds into one [quiet] line (see docs/proactivity.md)
nyra calendar <add|list|remove|import|check>  calendar events (before-meeting trigger input): add manually or import from .ics; events only come from here, Nyra cannot read Google/Outlook calendars (see docs/calendar.md)
nyra models [list|show <model>|refresh|fallback|rows|handoff|preset|health]   look up model context windows, refresh model data, show fallback chain and this month's switches, list the four model rows, view rate-limit handoff summaries, set the degradation preset and view the health ledger (see docs/model-catalog.md)
nyra setup                     first-run wizard
nyra init [--name name] [--role researcher|assistant|shopkeeper|custom] [--work job] [--persona style] [--redline redline] [--agent default] [--yes] [--force]   guided onboarding: three questions (name, job, style/redlines) -> Soul + role skill pack + a reviewable checklist, applied only after you confirm; then a ready briefing (see docs/onboarding.md)
nyra templates <list|show <role>|apply <role>|export <role> <file>|import <file>>   one-click role templates: researcher / assistant / shopkeeper (Soul + skill pack + permission rules in one pack, shareable as local files; imports are validated first; different from nyra template business-process templates, see docs/onboarding.md)
nyra wake                      wake up: resend the ready briefing once (who I am, what I do, my redlines, 0 tokens this time), to the terminal + your inbox
nyra --example [file]          local example task (no model calls, no cost)
nyra permissions ...           Poppy site permission intents (local ledger; records, never grants)
nyra eigenflux ...             EigenFlux checks and local network limits

Model fallback is off by default (only when you turn it on, only to allowed providers).`;

/** 当前界面语言的 --help 文本。 */
export function usageText(): string { return getLang() === "en" ? USAGE_EN : USAGE; }

/**
* CLI 入口的语言初始化：--lang > NYRA_LANG > config.language > 系统语言 > en。
* 返回去掉 --lang 后的 argv；--lang 值非法时 error 有值。
*/
export function initLang(argv: string[], config: Record<string, unknown> | null): { argv: string[]; error?: string } {
  const flag = extractLangFlag(argv);
  if (flag.value !== undefined && flag.lang === null) {
    setLang(detectLang({ config }));
    return { argv: flag.rest, error: t("lang.badFlag", { value: flag.value }) };
  }
  setLang(detectLang({ flag: flag.lang, config }));
  return { argv: flag.rest };
}

export interface CliArgs {
  help: boolean; version: boolean;
  listProviders: boolean; listModels: boolean; listProfiles: boolean;
  listSkills: boolean; listSessions: boolean; listMcp: boolean;
  compact: string | null; resume: string | null; resumeRun: string | null;
  planMode: boolean; executePlan: boolean; approvePlan: string | null;
  verify: string | null; verifyTimeout: number | null; verifyRetries: number | null;
  /** 缺口 29：本次运行挂的交付契约 id；null = 不挂契约。 */
  contract: string | null;
  /** P2-2：本次运行的成本上限（美元）；null = 不设上限。 */
  maxCost: number | null;
  /** 本次运行禁用的工具（可重复 --disable-tool）。 */
  disableTools: string[];
  /** 功能开关的 CLI 覆盖（--enable-feature / --disable-feature，可重复）。 */
  enableFeatures: string[];
  disableFeatures: string[];
  /** --add-dir：额外可写根（可重复）。 */
  addDirs: string[];
  trustAgentsVerify: boolean;
  jsonMode: boolean; quiet?: boolean; verbose?: boolean; autoCompact: boolean; autoCompactThreshold: number | null;
  poppy: boolean; fallback: boolean; noFallback: boolean;
  discoverPoppy: string | null; inspectPoppyIdentity: string | null;
  provider?: string; model?: string; profile?: string;
  mode?: string | undefined; maxTurns: number | null; contextWindow: number | null;
  /** 缺口 4：本次运行的代笔渠道（--channel gmail）；null = 不注入文风画像。 */
  channel?: string | null;
  /** 缺口 16：本次运行附带的图片（--image，可重复）与视频（--video，可重复）。 */
  images: string[];
  videos: string[];
  /** 缺口 15：本次运行附带的语音（--voice，单段音频；不填 = 纯文字任务）。 */
  voice?: string | null;
  /** 缺口 15：任务跑完后把结果读出来（--speak；默认关）。 */
  speak: boolean;
  /** 第 1 批 G-P2-17：显式确认跳过审阅（--yes；只对 --voice 的先审后发生效）。 */
  yes: boolean;
  workdir: string; trust: boolean;
  sandbox?: string | null; sandboxId?: string | null; sandboxTemplate?: string | null; sandboxTimeout: number | null;
  /** G-P1-39：单次换命令后端（--backend <id>；不填走配置文件 active）。 */
  backend?: string | null;
  doctor: boolean; setup: boolean; example: boolean; exampleFile?: string;
  /** 界面语言 --lang zh|en（main 入口已先取出并生效；这里只为 parseArgs 单独调用时不报未知选项）。 */
  lang?: string;
  task?: string | undefined; unknown?: string;
  /** 第 46 批：数值旗标非法（部分解析/越界/非有限）时的说明；main 报错退出 2。 */
  invalid?: string;
  subcommand?: string; subArgs?: string[];
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    help: false, version: false,
    listProviders: false, listModels: false, listProfiles: false,
    listSkills: false, listSessions: false, listMcp: false,
    compact: null, resume: null, resumeRun: null,
    planMode: false, executePlan: false, approvePlan: null,
    verify: null, verifyTimeout: null, verifyRetries: null, contract: null, maxCost: null, disableTools: [], enableFeatures: [], disableFeatures: [], addDirs: [],
    trustAgentsVerify: false, jsonMode: false, quiet: false, verbose: false, autoCompact: false,
    autoCompactThreshold: null, poppy: false, fallback: false, noFallback: false,
    discoverPoppy: null, inspectPoppyIdentity: null,
    maxTurns: null, contextWindow: null, channel: null, images: [], videos: [],
    voice: null, speak: false, yes: false,
    workdir: ".", trust: false, sandboxTimeout: null,
    doctor: false, setup: false, example: false,
  };
  const positional: string[] = [];
  const valueFlags = new Set([
      "--provider", "--model", "--profile", "--mode", "--max-turns", "--context-window",
      "--compact", "--resume", "--resume-run", "--verify", "--verify-timeout", "--verify-retries",
      "--contract",
      // 第 46 批：这五个此前不在白名单里，switch 分支是死代码（旗标不可达）。
      "--max-cost", "--disable-tool", "--enable-feature", "--disable-feature", "--add-dir",
      "--auto-compact-threshold", "--discover-poppy", "--inspect-poppy-identity",
      "--approve-plan", "--workdir", "--sandbox", "--sandbox-id", "--sandbox-template", "--sandbox-timeout",
      "--backend",
      "--lang", "--channel", "--image", "--video", "--voice",
    ]);
  // 第 46 批：数值严格解析——全串匹配 + 有限 + 区间，parseInt/parseFloat 的
  // 部分解析（5abc→5、1e9→1、Infinity）一律判非法。区间与网关口径对齐：
  // maxTurns ≤200（gateway applySettings）、verifyTimeout ≤3600、
  // verifyRetries ≤10；contextWindow 按模型目录（最大约 1M）留余量到 10M、
  // 下限 1024（更小连系统提示都装不下）；--max-cost 须有限且 >0。
  const strictInt = (flag: string, value: string, min: number, max: number): number | null => {
    if (!/^-?\d+$/.test(value)) { args.invalid = `${flag} 必须是 ${min}–${max} 的整数（收到 ${value}）`; return null; }
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < min || n > max) {
      args.invalid = `${flag} 必须是 ${min}–${max} 的整数（收到 ${value}）`;
      return null;
    }
    return n;
  };
  const strictFloat = (flag: string, value: string, ok: (n: number) => boolean, want: string): number | null => {
    if (!/^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value)) {
      args.invalid = `${flag} 必须是${want}（收到 ${value}）`;
      return null;
    }
    const n = Number(value);
    if (!Number.isFinite(n) || !ok(n)) {
      args.invalid = `${flag} 必须是${want}（收到 ${value}）`;
      return null;
    }
    return n;
  };
  // 空格形式与 --flag=value 形式共用同一赋值分支（第 46 批：旧 = 形式走
  // parseArgs 递归 + Object.assign，会把已解析参数整表抹掉）。
  const applyValueFlag = (flag: string, value: string): void => {
    switch (flag) {
      case "--provider": args.provider = value; break;
      case "--model": args.model = value; break;
      case "--profile": args.profile = value; break;
      case "--mode": args.mode = value; break;
      case "--max-turns": args.maxTurns = strictInt(flag, value, 1, 200); break;
      case "--context-window": args.contextWindow = strictInt(flag, value, 1024, 10_000_000); break;
      case "--compact": args.compact = value; break;
      case "--resume": args.resume = value; break;
      case "--resume-run": args.resumeRun = value; break;
      case "--verify": args.verify = value; break;
      case "--contract": args.contract = value; break;
      case "--max-cost": args.maxCost = strictFloat(flag, value, (n) => n > 0, "有限且大于 0 的美元数"); break;
      case "--disable-tool": args.disableTools.push(value); break;
      case "--enable-feature": args.enableFeatures.push(value); break;
      case "--add-dir": args.addDirs.push(value); break;
      case "--disable-feature": args.disableFeatures.push(value); break;
      case "--verify-timeout": args.verifyTimeout = strictInt(flag, value, 1, 3600); break;
      case "--verify-retries": args.verifyRetries = strictInt(flag, value, 0, 10); break;
      case "--auto-compact-threshold": args.autoCompactThreshold = strictFloat(flag, value, (n) => n > 0 && n < 1, "0 到 1 之间（不含端点）的小数"); break;
      case "--discover-poppy": args.discoverPoppy = value; break;
      case "--inspect-poppy-identity": args.inspectPoppyIdentity = value; break;
      case "--approve-plan": args.approvePlan = value; break;
      case "--workdir": args.workdir = value; break;
      case "--sandbox": args.sandbox = value; break;
      case "--sandbox-id": args.sandboxId = value; break;
      case "--sandbox-template": args.sandboxTemplate = value; break;
      case "--sandbox-timeout": args.sandboxTimeout = strictInt(flag, value, 1, 86400); break;
      case "--backend": args.backend = value; break;
      case "--lang": args.lang = value; break;
      case "--channel": args.channel = value; break;
      case "--image": args.images.push(value); break;
      case "--video": args.videos.push(value); break;
      case "--voice": args.voice = value; break;
    }
  };
  const subcommands = subcommandSet();
  // 子命令 early-return 之前先扫一遍 --provider/--model：setup/--example/doctor
  // 从 args.provider 取值，否则子命令后的 flag 永远填不进来（setup --provider nope
  // 会按配置文件里的 provider 跑）。schedule/task 等仍从 subArgs 取自己的参数，不受影响。
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = argv[i + 1];
    if (a === "--provider" && next !== undefined) args.provider = next;
    else if (a === "--model" && next !== undefined) args.model = next;
    else if (a.startsWith("--provider=")) args.provider = a.slice("--provider=".length);
    else if (a.startsWith("--model=")) args.model = a.slice("--model=".length);
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (i === 0 && subcommands.has(a)) {
      args.subcommand = a;
      args.subArgs = argv.slice(1);
      return args;
    }
    if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--version" || a === "-V") args.version = true;
    else if (a === "--list-providers") args.listProviders = true;
    else if (a === "--list-models") args.listModels = true;
    else if (a === "--list-profiles") args.listProfiles = true;
    else if (a === "--list-skills") args.listSkills = true;
    else if (a === "--list-sessions") args.listSessions = true;
    else if (a === "--list-mcp") args.listMcp = true;
    else if (a === "--plan") args.planMode = true;
    else if (a === "--execute-plan") args.executePlan = true;
    else if (a === "--trust-agents-verify") args.trustAgentsVerify = true;
    else if (a === "--json") args.jsonMode = true;
    else if (a === "--quiet") args.quiet = true;
    else if (a === "--verbose") args.verbose = true;
    else if (a === "--auto-compact") args.autoCompact = true;
    else if (a === "--poppy") args.poppy = true;
    else if (a === "--fallback") args.fallback = true;
    else if (a === "--no-fallback") args.noFallback = true;
    else if (a === "--trust") args.trust = true;
    else if (a === "--speak") args.speak = true;
    else if (a === "--yes") args.yes = true;
    else if (a === "--example") args.example = true;
    else if (valueFlags.has(a)) {
      const value = argv[++i];
      if (value === undefined) { args.unknown = a; break; }
      applyValueFlag(a, value);
      if (args.invalid) break;
    } else if (a.startsWith("--") && a.includes("=")) {
      // 第 46 批：按第一个 = 切分（值里再有 = 不截断，如 --verify=a=b）；
      // 与空格形式共用 applyValueFlag，不再递归 + Object.assign 抹掉
      // 已解析参数（--provider x --max-turns=3 曾丢 provider，
      // --image a --image=b 曾丢 a）。
      const eq = a.indexOf("=");
      const flag = a.slice(0, eq);
      const value = a.slice(eq + 1);
      if (valueFlags.has(flag)) {
        applyValueFlag(flag, value);
        if (args.invalid) break;
      } else { args.unknown = a; break; }
    } else if (a.startsWith("-")) { args.unknown = a; break; }
    else positional.push(a);
  }
  if (args.example && positional[0]) args.exampleFile = positional[0];
  else if (positional[0]) args.task = positional[0];
  if (positional.length > 1 && !args.example) args.unknown = positional[1]!;
  return args;
}
