// src/config.ts — 配置解析，与 Python 版 nyra/config.py 同格式、同语义。
// 第 2 阶段补全：第 1 阶段的骨架 + getProviderPresets 校验、resolveProfile、
// resolveSandbox、validateMode、兜底链完整语义（CLI 排除、未知跳过、空列表=无兜底）、
// 密码箱回退（vault.ts 解密，不再只判存在）。
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, chmodSync } from "node:fs";
import {
  chmod as chmodAsync, mkdir as mkdirAsync, readFile as readFileAsync,
  stat as statAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { join } from "node:path";
import { getCredential } from "./vault.ts";
import { getFileKey } from "./keystore.ts";

import { effectiveValue } from "./enforcedConfig.ts";
import { PROTO_KEYS, SANDBOX_BACKENDS } from "./configSecurity.ts";
import { VERSION, resolveHome } from "./version.ts";
export { VERSION, resolveHome };
import { atomicWriteFileAsync, atomicWriteFileSync } from "./fsyncCoalesce.ts";


export interface ProviderPreset {
  baseUrl: string | null;
  defaultModel: string | null;
  envKey: string | null;
  connector: string | null;
  allowedHosts: string[];
  models: string[];
  auth?: "cli";
  /** 工具级 strict 开关（十年清单第 4 项）：不填时按 src/toolStrict.ts 的
   * 支持表默认；只对自定义 provider 生效，内置预置不走这条（不要往内置
   * PROVIDERS 条目里加字段，会动 CONFIG-MAP）。 */
  strictTools?: boolean;
}

/** 15 个内置 provider，与 Python 版 nyra/config.py 的 PROVIDERS 一一对应。 */
export const PROVIDERS: Record<string, ProviderPreset> = {
  deepseek: { baseUrl: "https://api.deepseek.com/v1", defaultModel: "deepseek-flash", envKey: "DEEPSEEK_API_KEY", connector: "custom.deepseek", allowedHosts: ["api.deepseek.com"], models: ["deepseek-flash", "deepseek-v4-pro"] },
  // OpenLux（openlux.ai）：AI API 中转站，一个 Key 调 300+ 模型（OpenAI 兼容）。
  // Key 按建 Key 时选的分组计费，不同分组带的模型不同；models 只列窗口已核实的，
  // 其余模型名照样能用 --model 透传（见 GUIDE.md）。
  openlux: { baseUrl: "https://api.openlux.ai/v1", defaultModel: "deepseek-v4.1-flash", envKey: "OPENLUX_API_KEY", connector: null, allowedHosts: ["api.openlux.ai"], models: ["deepseek-v4.1-flash", "claude-sonnet-5-5", "claude-opus-5-5", "claude-sonnet-5", "claude-fable-5-2", "gemini-3.8-flash", "gemini-3.7-flash"] },
  xai: { baseUrl: "https://api.x.ai/v1", defaultModel: "grok-4.3", envKey: "XAI_API_KEY", connector: "custom.xai", allowedHosts: ["api.x.ai"], models: ["grok-4.3", "grok-4.5"] },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", defaultModel: "nousresearch/hermes-4-14b", envKey: "OPENROUTER_API_KEY", connector: null, allowedHosts: [], models: ["nousresearch/hermes-4-14b", "nousresearch/hermes-4-70b"] },
  ollama: { baseUrl: "http://localhost:11434/v1", defaultModel: "qwen2.5:7b", envKey: null, connector: null, allowedHosts: [], models: ["qwen2.5:7b"] },
  openai: { baseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4o-mini", envKey: "OPENAI_API_KEY", connector: null, allowedHosts: [], models: ["gpt-4o-mini"] },
  qwen: { baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", defaultModel: "qwen-plus", envKey: "DASHSCOPE_API_KEY", connector: null, allowedHosts: ["dashscope.aliyuncs.com"], models: ["qwen-plus", "qwen-turbo", "qwen3-max"] },
  kimi: { baseUrl: "https://api.moonshot.cn/v1", defaultModel: "kimi-k3", envKey: "MOONSHOT_API_KEY", connector: null, allowedHosts: ["api.moonshot.cn", "api.moonshot.ai"], models: ["kimi-k3", "kimi-k2.6", "kimi-k2.5"] },
  glm: { baseUrl: "https://open.bigmodel.cn/api/paas/v4", defaultModel: "glm-5.3", envKey: "ZHIPU_API_KEY", connector: null, allowedHosts: ["open.bigmodel.cn", "api.z.ai"], models: ["glm-5.3", "glm-5.2", "glm-4.7-flash", "glm-4.5-flash"] },
  gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", defaultModel: "gemini-2.5-flash", envKey: "GEMINI_API_KEY", connector: null, allowedHosts: ["generativelanguage.googleapis.com"], models: ["gemini-2.5-flash", "gemini-2.5-pro"] },
  mistral: { baseUrl: "https://api.mistral.ai/v1", defaultModel: "mistral-small-latest", envKey: "MISTRAL_API_KEY", connector: null, allowedHosts: ["api.mistral.ai"], models: ["mistral-small-latest", "mistral-medium-latest", "mistral-large-latest", "codestral-latest"] },
  groq: { baseUrl: "https://api.groq.com/openai/v1", defaultModel: "llama-3.3-70b-versatile", envKey: "GROQ_API_KEY", connector: null, allowedHosts: ["api.groq.com"], models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "openai/gpt-oss-120b"] },
  together: { baseUrl: "https://api.together.xyz/v1", defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo", envKey: "TOGETHER_API_KEY", connector: null, allowedHosts: ["api.together.xyz"], models: ["meta-llama/Llama-3.3-70B-Instruct-Turbo", "meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo", "Qwen/Qwen2.5-72B-Instruct-Turbo"] },
  codex: { baseUrl: "cli://codex", defaultModel: "codex-default", envKey: null, connector: null, allowedHosts: [], models: ["codex-default"], auth: "cli" },
  custom: { baseUrl: null, defaultModel: null, envKey: "NYRA_API_KEY", connector: null, allowedHosts: [], models: [] },
};

// 读侧禁读清单的默认值：全新 home 下 .env 与私钥默认拒读（第四份审计 P0）。
// 放在 config.ts 供 DEFAULT_CONFIG、tools.ts、configExplain.ts 共用。
export { DEFAULT_DENY_READ_GLOBS } from "./pathGuard.ts";
import { DEFAULT_DENY_READ_GLOBS } from "./pathGuard.ts";

export const DEFAULT_CONFIG: Record<string, unknown> = {
  provider: "deepseek",
  model: "deepseek-flash",
  mode: "auto",
  // 读侧禁读清单的默认值：全新 home 下 .env 与私钥默认拒读（第四份审计 P0）。
  // 用户显式把 deny_read_globs 改成 [] 可以放宽，配置项本身保留。
  deny_read_globs: [...DEFAULT_DENY_READ_GLOBS],
  max_turns: 20,
  context_window_tokens: null,
  auto_compact_enabled: false,
  auto_compact_threshold: 0.8,
  profiles: {},
  mcp_servers: {},
  mcp_enabled: false,
  // 更新检查：默认关闭（隐私政策承诺不联网回报）。只有显式改成 true 后，
  // `nyra update-check` 才会联网查 GitHub Releases latest；关闭时绝不联网。
  update_check_enabled: false,
  // M2：Jev 式快速决策路由（群聊没 @ 谁时，便宜模型先判该谁接）。
  // 默认关闭（opt-in）；开了才分流，判不出来回落全员回答。
  // jev_model 是路由用的便宜模型；jev_confidence_threshold 低于它就回落。
  jev_router_enabled: false,
  jev_model: "deepseek-flash",
  jev_confidence_threshold: 0.6,
  // 缺口 17：对外 MCP 服务（Nyra 当 MCP 服务器，供别的 agent 调记忆与任务）。
  // 默认关闭；allow_writes 默认 false = 只读（search_memory / query_evidence），
  // 写操作（add_memory / forget_session / dispatch_task）须显式开 allow_writes，
  // 且每次写操作都要过独立审查层（reviewer 未开启时写操作直接拒绝，fail-closed）。
  mcp_server: { enabled: false, allow_writes: false },
  // 缺口 12：对端协作（Agent 间直接协作：互问、交接、共享上下文）。
  // 默认关闭；list 里每项 { name, url }（名字只认字母数字、下划线与连字符，
  // 地址只认 http/https 的网关 /mcp 端点）；对端网关 token 不放这里，
  // 用 `nyra peer auth <名字>` 存密码箱，或 NYRA_PEER_TOKEN_<名字> 环境变量。
  peers: { enabled: false, list: [] },
  // 缺口 28：Soul 身份层——这里只有“当前运行用哪个 Soul 文件”的指针
  // （~/.nyra/souls/<agent>.json），身份（名字/人格/目标）与 Tenets 全在
  // Soul 文件里，不在 config 里；换模型只改 provider/model，不动 Soul。
  soul: { agent: "default" },
  // Bot 方向 Phase 3：双场景 Bot 内核（场景 A 外部 IM + 场景 B 自动化监控）。
  // 默认全关；telegram.enabled 开了才轮询。角色只认 owner / admins /
  // members 三张白名单，默认 guest 只读；owner/admin 的写操作逐次走聊天内
  // 审批（approvalBridge），审批 TTL 默认 60 秒、超时自动拒绝。notifier
  // （主动推送：Heartbeat 巡查 + Watch 文件变化 + 任务结果）默认全关，
  // 须显式开 + 配 owner + 配目标会话才推；任务结果默认只推失败。
  bot: {
    enabled: false,
    mention_only: true,
    max_turns: 12,
    timeout_ms: 120000,
    per_user_daily_limit: 100,
    per_chat_per_minute_limit: 10,
    daily_token_budget_usd: null,
    admins: [],
    owner: null,
    members: [],
    approval_timeout_ms: 60000,
    approval_chat_id: null,
    chat_system_prompts: {},
    profiles: {},
    notifier: {
      enabled: false,
      target_chat_id: null,
      heartbeat_interval_ms: 300000,
      notify_cooldown_ms: 3600000,
      notify_tasks: "failures",
      queue_depth_warn: 5,
      pending_approval_warn_minutes: 10,
      watches: [],
    },
    attachment_max_bytes: 10 * 1024 * 1024,
    attachment_text_chars: 20000,
    telegram: { enabled: false, username: null },
  },
  // P0-5：权限规则语言（学 Claude Code 的 Tool(specifier)）。空 = 走默认交互式审批。
  // 例：deny: ["Bash(rm -rf *)"], allow: ["Bash(git *)", "Edit(src/**)"].
  permissions: { allow: [], ask: [], deny: [] },
  // P2-2：成本硬顶。max_cost_usd 为单次运行上限（美元），pricing 按模型配单价
  // （input_per_1m / output_per_1m）；未配单价时金额未知，不做超支判定。
  max_cost_usd: null,
  // 可靠性打磨第 2 项第一批：并发预算预留。strict_unknown_amount 默认
  // true（fail-closed）：配了上限却算不出金额时暂停任务等人工处理，
  // 而不是继续跑；显式设 false 回到旧行为（算不出就继续跑、不假装封顶）。
  budget: { strict_unknown_amount: true },
  // 辅助任务走便宜模型（对齐 Alma 的 Tool Model）：压缩摘要与子 Agent 默认模型。
  // 与主模型相同时会被忽略（等于没配）。
  compact_model: null,
  delegate_model: null,
  // H-7：嵌套委派深度上限（默认 2，整数 1–5；非法回 2）。子 agent 默认
  // 不能再委派（flat），只有被授予 orchestrator 角色的才能再往下派。
  delegate_max_depth: 2,
  // GROK-6：信任阶梯（见 docs/trust-ladder.md）。required_successes = 每级
  // 升级要攒的连续成功次数（默认 5，整数 1–20，非法回 5）；spot_check_rate =
  // 每次记成功被随机抽查的概率（默认 0.1，0–0.5，非法回 0.1）。
  trust_ladder: { required_successes: 5, spot_check_rate: 0.1 },
  // Pi Bot 借鉴第 3 条：卡住步骤看门狗（见 docs/reconciler.md）。enabled
  // 默认关（显式 opt-in 才自动巡查；手动 nyra reconciler scan 不受开关
  // 限制）；stuck_after_seconds = 多少秒无进展算卡住（默认 1800，整数
  // 60–86400）；max_retries = 每任务最多自动重排几次（默认 2，整数 0–5，
  // 超限进 blocked 只等人）；scan_interval_seconds = 守护进程每几秒扫一
  // 遍（默认 300，整数 60–3600）。数字不合法时回退默认值。
  reconciler: { enabled: false, stuck_after_seconds: 1800, max_retries: 2, scan_interval_seconds: 300 },
  // 缺口 32：变化监测例程 Watch / Watch-with-action（见 docs/watch.md）。
  // enabled 默认关（显式 opt-in 才自动巡查；手动 nyra watch check 不受
  // 开关限制）；default_interval_seconds = 没配 --every-seconds 的监测
  // 默认每几秒检查一次（默认 3600，整数 60–86400，非法回默认）。
  watch: { enabled: false, default_interval_seconds: 3600 },
  // 缺口 24：Plan/Act 分模型。plan_model = 规划阶段（--plan / buildPlan）用的强推理模型；
  // act_model = 执行阶段（Act）用的便宜模型（不填沿用主模型）。与主模型相同会被忽略。
  plan_model: null,
  act_model: null,
  // 缺口 16：图像 / 视频输入（见 docs/vision.md）。max_bytes = 单张图片上限
  // （默认 10MB）；max_frames = 单个视频最多抽几帧（默认 6）；max_images =
  // 一次最多附几张图片（默认 5）；video_max_bytes = 单个视频上限（默认 50MB）；
  // max_videos = 一次最多附几个视频（默认 3）。数字不合法时回退默认值。
  vision: { max_bytes: 10 * 1024 * 1024, max_frames: 6, max_images: 5, video_max_bytes: 50 * 1024 * 1024, max_videos: 3 },
  // 缺口 15：语音指挥（见 docs/voice.md）。max_bytes = 单段音频上限（默认
  // 25MB）；max_seconds = 单段最长（默认 600 秒）；stt_model/tts_model =
  // 云端语音模型（默认 whisper-1/tts-1）；tts_enabled = 任务跑完后自动回读
  // （默认关）；stt_local_binary/stt_local_model = 本地 whisper.cpp 的二进
  // 制与模型文件（都配好才走本地，否则走云端）；stt_language 默认 auto；
  // tts_player = 回读播放器（不配只保存文件）；两个单价不配时花费记 null。
  voice: { max_bytes: 25 * 1024 * 1024, max_seconds: 600, stt_model: "whisper-1", tts_model: "tts-1", tts_voice: "alloy", tts_enabled: false, stt_local_binary: null, stt_local_model: null, stt_language: "auto", tts_player: null, stt_price_per_min_usd: null, tts_price_per_1k_chars_usd: null },
  // 缺口 23：办公成品导出（见 docs/office.md）。max_bytes = 单个导出文件
  // 上限（默认 10MB）；mark_unverified = 无来源的数字在正文里标“未核实”
  // （默认开；关了也仍进核查小节与 office_exported 事件）。
  office: { max_bytes: 10 * 1024 * 1024, mark_unverified: true },
  // 候选提案 4：媒体抓取（见 docs/media-ingest.md）。enabled 默认关（显式
  // opt-in）；max_duration_seconds = 单个视频最长（默认 3600 秒）；
  // max_bytes = 单次下载/音频上限（默认 2GB）；rate_limit = 下载限速
  // （默认 1M）；sub_langs = 字幕语言（默认 zh,en）。数字不合法时回退默认值。
  media: { enabled: false, max_duration_seconds: 3600, max_bytes: 2 * 1024 * 1024 * 1024, rate_limit: "1M", sub_langs: "zh,en" },
  // 缺口 24：子 agent（delegate）独立的推理档位；不填沿用全局 reasoning_effort。
  delegate_reasoning_effort: null,
  // 缺口 24：轻量 Repo Map（规划阶段注入函数/类签名地图）。enabled 默认关（显式 opt-in）；
  // token_budget 是预算（默认 1000）；只 map 常见代码文件，跳过 node_modules 等。
  repo_map: { enabled: false, token_budget: 1000 },
  // 缺口 24：LSP 语言服务器（诊断 + 符号查询，只读）。默认空 = 不启用、零开销。
  // 例：{"servers":[{"command":"typescript-language-server","args":["--stdio"],"extensions":[".ts",".tsx"]}]}
  lsp: { servers: [] },
  // 推理档位与输出冗长度（对齐 Codex）：minimal/low/medium/high/xhigh；null = 用 provider 默认。
  reasoning_effort: null,
  verbosity: null,
  // 工具集裁剪：每轮少发 schema 就等于每轮省钱；支持前缀通配（如 "comp*"）。
  disabled_tools: [],
  // 工具检索（延迟加载）：默认关；开启后只发核心工具 + search_tools 命中的。
  tool_search: { enabled: false, top_k: 12 },
  // 功能开关（对齐 Codex [features]）：键名为开关名，值为布尔；未知键会告警。
  features: {},
  // 上线红线（docs/VISION-NEXT.md 第七节）的可调项：阈值按项目调、检查项可显式忽略。
  redlines: { thresholds: {}, ignore: [] },
  // 额外可写根（对齐 Codex --add-dir）：工作目录之外、显式允许写入的绝对路径。
  extra_writable_dirs: [],
  pricing: {},
  mcp_presets: ["memory", "sequential-thinking", "fetch", "time"],
  mcp_preset_args: {},
  fallback_enabled: false, // 默认关闭：模型自动兜底只由用户自己开启（用户定的安全事项）。
  fallback_providers: ["deepseek", "xai", "ollama"],
  custom_providers: {},
  sandbox: "auto",
  // 调研报告第 9 项：OS 级分级沙箱（学 Codex CLI）——沙箱模式与默认网络。
  // sandbox_mode 默认 workspace-write；sandbox_allow_net 默认 false（断网）。
  sandbox_mode: "workspace-write",
  sandbox_allow_net: false,
  e2b_template: "base",
  e2b_timeout: 3600,
  e2b_sandbox_id: null,
  // 缺口 6：原生应用连接器。默认全部关闭（显式 opt-in）；这里只有开关，
  // 绝不放 client_id / client_secret / token——凭证只存密码箱（见 vault.ts）。
  // 目前只有 gmail：{ enabled: false }。
  connectors: { gmail: { enabled: false } },
  // 缺口 10：独立审查层（学 Dots Auto-review / Meta Muse Sentinel / Goose
  // Adversary Mode）。默认关闭（显式 opt-in）；开启后敏感工具调用先过独立
  // 审查 agent（独立上下文、只读原始任务与最近消息、便宜模型），结论进证据链；
  // 审查失败即拦截（fail-closed，不学 Goose 的 fail-open）。
  // provider/model 不填时沿用 smart_approvals.reviewer_*，再没有用 deepseek /
  // deepseek-flash；tools 不填时用默认被审集（write/edit/apply_patch/shell/
  // memory_forget/memory_delete/gmail_send/http_post/submit_bughunt_report/marketplace_install/marketplace_publish）；rules 是用户用自然语言
  // 写的额外审查规则（审查提示里原样交给审查模型）。
  reviewer: { enabled: false, provider: null, model: null, tools: null, rules: [] },
  // 缺口 13：验收者（学 MiniMax verifier / Devin 协调者 / Gas Town 合并队列）。
  // 默认关闭（显式 opt-in）；开启后并行子 agent 的产出合入前先过验收门
  // （确定性检查 + 便宜模型复核，结论进证据链）；rework 默认关闭，开了也
  // 最多重做 1 次（受委派预算与成本硬顶约束）。provider/model 不填时沿用
  // reviewer 的便宜模型链（smart_approvals.reviewer_*，再没有用 deepseek /
  // deepseek-flash）；rules 是用户用自然语言写的额外验收规则。
  verifier: { enabled: false, provider: null, model: null, rework: false, rules: [] },
  // H3：夜间“做梦代谢”（默认关）。enabled 开关、at 每夜时间、summarize_with_model
  // 写小结是否额外调一次模型润色（默认关）、prune_stale_days 待确认候选多少天
  // 未决算过期清掉。详见 docs/dream.md。
  dream: { enabled: false, at: "03:00", summarize_with_model: false, prune_stale_days: 90 },
  // 缺口 11：技能自沉淀闭环（学 OpenClaw Skill Workshop / Hermes 自写技能）。
  // 默认关闭（显式 opt-in）；开启后成功运行收尾时自动起草技能草稿（Markdown +
  // frontmatter，附来源运行与质量分），低质草稿出生即归档；安装永远要人批准
  // （`nyra skills approve`），自动起草 ≠ 自动安装。min_steps 是起草门槛
  // （一次运行至少这么多次工具调用）；auto_archive_days 是已装技能多久没人用
  // 就归档（`nyra skills sweep` 用）；require_verified 为 true 时只有 verified
  // 的运行才能沉淀。十年清单第 8 项：max_admits_per_day 是每天入库上限
  // （批准安装数达到上限后当天不再批准）；入库另有验证门（`nyra skills verify`
  // 先跑通一次），与人工批准是两道门。
  skill_sedimentation: { enabled: false, min_steps: 3, auto_archive_days: 30, require_verified: false, max_admits_per_day: 5 },
};

export const VALID_MODES = ["readonly", "auto", "full", "creator"] as const;
// 沙箱后端只维护一份：直接复用 sandbox.ts 的 SANDBOX_BACKENDS（含 macOS seatbelt、
// Windows jobobject），CLI 参数、config.json 与网关走同一张表。
export const VALID_SANDBOXES = SANDBOX_BACKENDS;
// 调研报告第 9 项：OS 级分级沙箱（学 Codex CLI）——三档沙箱模式。
export const VALID_SANDBOX_MODES = ["read-only", "workspace-write", "danger-full-access"] as const;
export const PLAINTEXT_HTTP_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/** 自定义 provider 条目（config.json 里是 snake_case）转内置预置格式。 */
export function normalizeCustomPreset(raw: Record<string, unknown>): ProviderPreset {
  return {
    baseUrl: (raw["base_url"] as string | null) ?? null,
    defaultModel: (raw["default_model"] as string | null) ?? null,
    envKey: (raw["env_key"] as string | null) ?? "NYRA_API_KEY",
    connector: (raw["connector"] as string | null) ?? null,
    allowedHosts: Array.isArray(raw["allowed_hosts"]) ? (raw["allowed_hosts"] as string[]) : [],
    models: Array.isArray(raw["models"]) ? (raw["models"] as string[]) : [],
  };
}

/** 查预置：先看 config.custom_providers（snake_case 条目要归一化），再看内置 14 个。 */
export function lookupPreset(config: Record<string, unknown>, name: string): ProviderPreset | undefined {
  const custom = (config["custom_providers"] as Record<string, Record<string, unknown>> | undefined)?.[name];
  if (custom && typeof custom === "object") return normalizeCustomPreset(custom);
  return PROVIDERS[name];
}

// ANGEL_* 环境变量已废弃：只作回退，用到时印一次废弃提示（第四份审计 P0）。
// 废弃提示只印一次，避免每轮调用都刷屏。
const warnedAngelEnv = new Set<string>();

/** 读 NYRA_<name>，旧 ANGEL_<name> 作回退；用到回退时印一次废弃提示。 */
export function envVar(name: string): string | undefined {
  const fresh = process.env["NYRA_" + name];
  if (fresh) return fresh;
  const legacy = process.env["ANGEL_" + name];
  if (legacy) {
    if (!warnedAngelEnv.has(name)) {
      warnedAngelEnv.add(name);
      process.stderr.write(`提示：ANGEL_${name} 已废弃，请改用 NYRA_${name}。\n`);
    }
    return legacy;
  }
  return undefined;
}

export function configPath(home: string): string {
  return join(home, "config.json");
}

/** config.json 大小上限（第 46 批）：超过按损坏处理（警告 + 默认值，原文件不动）。 */
export const MAX_CONFIG_BYTES = 1024 * 1024;

/**
 * 已知顶层键 = DEFAULT_CONFIG 的键 + 代码里实际读取但不在默认表里的键。
 * 未知键只警告不拒绝（防拼错静默失效，如 max_cost 写成 maxcost）。
 */
const EXTRA_KNOWN_CONFIG_KEYS = [
  "language", "enforced", "verify_command", "verify_timeout", "verify_retries",
  "context_window", "profile", "skills", "hooks", "smart_approvals", "peer_card",
  "computer_use_opt_in", "skip_workspace_trust", "mcp_cost_limit_usd",
  "monthly_cost_limit_usd", "mcp_tool_costs", "local_router",
  "step_checkpoint_store", "step_checkpoint_remote_url",
];
const KNOWN_CONFIG_KEYS = new Set([...Object.keys(DEFAULT_CONFIG), ...EXTRA_KNOWN_CONFIG_KEYS]);

// loadConfig 一次运行会被调很多次：同类警告每进程只印一次，不刷屏。
const warnedConfigIssues = new Set<string>();
function warnConfigOnce(key: string, message: string): void {
  if (warnedConfigIssues.has(key)) return;
  warnedConfigIssues.add(key);
  process.stderr.write(message + "\n");
}

/** 递归滤掉原型污染键（任意深度，深度上限 64）；返回滤掉的路径数。 */
function stripProtoKeys(value: unknown, depth: number): number {
  if (depth > 64 || !value || typeof value !== "object") return 0;
  let stripped = 0;
  if (Array.isArray(value)) {
    for (const v of value) stripped += stripProtoKeys(v, depth + 1);
    return stripped;
  }
  const obj = value as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (PROTO_KEYS.has(k)) { delete obj[k]; stripped++; continue; }
    stripped += stripProtoKeys(obj[k], depth + 1);
  }
  return stripped;
}

/**
 * 第 46 批：数值键校验。口径与 config 损坏一致但只回落该键——警告 +
 * 该键回默认值，原文件不动（Infinity/负数/越界不得静默生效：
 * max_cost_usd=1e999 解析成 Infinity 等于没有硬顶，负数等于一开跑就触顶）。
 */
function sanitizeNumericKeys(cfg: Record<string, unknown>, saved: Record<string, unknown>): void {
  const bad = (key: string, want: string, fallback: unknown): void => {
    warnConfigOnce(`num:${key}:${String(saved[key])}`,
      `警告：config.json 的 ${key}=${String(saved[key])} 不合法（须为${want}），本次按默认值 ${String(fallback)} 运行；原文件未改`);
    cfg[key] = fallback;
  };
  if ("max_cost_usd" in saved && saved["max_cost_usd"] !== null) {
    const v = saved["max_cost_usd"];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) bad("max_cost_usd", "有限且大于 0 的美元数或 null", null);
  }
  if ("max_turns" in saved) {
    const v = saved["max_turns"];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 200) bad("max_turns", "1–200 的整数", 20);
  }
  if ("context_window_tokens" in saved && saved["context_window_tokens"] !== null) {
    const v = saved["context_window_tokens"];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1024 || v > 10_000_000) {
      bad("context_window_tokens", "1024–10000000 的整数或 null", null);
    }
  }
  if ("verify_timeout" in saved) {
    const v = saved["verify_timeout"];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 3600) {
      warnConfigOnce(`num:verify_timeout:${String(v)}`,
        `警告：config.json 的 verify_timeout=${String(v)} 不合法（须为 1–3600 的整数），本次忽略该键；原文件未改`);
      delete cfg["verify_timeout"];
    }
  }
  if ("verify_retries" in saved) {
    const v = saved["verify_retries"];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 10) {
      warnConfigOnce(`num:verify_retries:${String(v)}`,
        `警告：config.json 的 verify_retries=${String(v)} 不合法（须为 0–10 的整数），本次忽略该键；原文件未改`);
      delete cfg["verify_retries"];
    }
  }
  if ("fallback_providers" in saved) {
    const v = saved["fallback_providers"];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
      bad("fallback_providers", "字符串数组", [...(DEFAULT_CONFIG["fallback_providers"] as string[])]);
    }
  }
}

/**
 * 已解析 config 的合并核心（第 91 批同步/async 共用）：顶层非对象拒绝、
 * 原型污染键过滤、未知键警告、浅合并、数值键校验，文案与回落口径
 * 逐字同旧版。返回 false = 顶层非对象（cfg 保持默认）。
 */
function applySavedConfig(cfg: Record<string, unknown>, saved: unknown): boolean {
  // 第 46 批：顶层非对象（数组/字符串/数字/null）拒绝——旧代码对数组
  // 做 Object.assign 会把下标当键合并进来。回默认 + 警告，原文件不动。
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
    process.stderr.write("警告：config.json 顶层不是对象，本次按默认配置运行；原文件未改，请修复或删除后重建\n");
    return false;
  }
  const savedObj = saved as Record<string, unknown>;
  const stripped = stripProtoKeys(savedObj, 0);
  if (stripped > 0) {
    warnConfigOnce("proto-keys", `警告：config.json 含 ${stripped} 个原型污染键（__proto__/constructor/prototype），已过滤；原文件未改`);
  }
  const unknown = Object.keys(savedObj).filter((k) => !KNOWN_CONFIG_KEYS.has(k));
  if (unknown.length) {
    warnConfigOnce(`unknown:${unknown.sort().join(",")}`,
      `警告：config.json 有未知键 ${unknown.join("、")}（不生效，检查是否拼错；不拒绝加载）`);
  }
  Object.assign(cfg, savedObj);
  sanitizeNumericKeys(cfg, savedObj);
  return true;
}

/**
 * 读 config.json（不存在则按 Python 版行为建默认文件）；损坏时返回默认值，不抛错。
 * @deprecated 第 91 批登记：async 路径改用 loadConfigAsync；同步版保留兼容。
 */
export function loadConfig(home?: string): Record<string, unknown> {
  const h = home ?? resolveHome();
  const cfg: Record<string, unknown> = { ...DEFAULT_CONFIG };
  const path = configPath(h);
  if (!existsSync(path)) {
    try {
      mkdirSync(h, { recursive: true, mode: 0o700 });
    } catch { /* 已存在时不改权限，与 Python 版一致 */ }
    if (process.platform !== "win32") {
      try { chmodSync(h, 0o700); } catch { /* Windows 没有 POSIX 权限位 */ }
    }
    try {
      // 首写 wx 排他（第 45 批）：两个进程同时首启，只有一个建
      // 文件；另一个拿到 EEXIST 后落到下面读对方建好的那份，
      // 不拿默认配置整本覆盖对方可能已改的设置。
      writeFileSync(path, JSON.stringify(DEFAULT_CONFIG, null, 2), { encoding: "utf-8", flag: "wx", mode: 0o600 });
      return cfg;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") {
        /* 只读目录时返回默认配置即可 */
        return cfg;
      }
      // 并发首写已建好：继续往下读那份。
    }
  }
  try {
    // 第 46 批：大小上限先于解析（畸形大文件不拖垮启动）。
    if (statSync(path).size > MAX_CONFIG_BYTES) {
      process.stderr.write("警告：config.json 超过 1MB 上限，本次按默认配置运行；原文件未改，请检查后修复\n");
      return cfg;
    }
    const saved: unknown = JSON.parse(readFileSync(path, "utf-8"));
    applySavedConfig(cfg, saved);
  } catch (err) {
    // 第 42 批：损坏回默认会放宽多项安全设置（mode/permissions/sandbox/
    // 成本顶），不能静默——stderr 明示，且 saveConfig 拒绝覆盖损坏原文件。
    process.stderr.write(`警告：config.json 损坏（${err instanceof Error ? err.message : String(err)}），本次按默认配置运行；原文件未改，请修复或删除后重建\n`);
  }
  return cfg;
}

/**
 * loadConfig 的 async 等价（第 91 批）：首写 wx 排他、1MB 上限、损坏/
 * 顶层非对象回默认 + 警告、合并核心（applySavedConfig）与同步版逐字
 * 一致，只把文件 IO 换成 fs/promises。同步版保留兼容。
 */
export async function loadConfigAsync(home?: string): Promise<Record<string, unknown>> {
  const h = home ?? resolveHome();
  const cfg: Record<string, unknown> = { ...DEFAULT_CONFIG };
  const path = configPath(h);
  let exists = true;
  try { await statAsync(path); } catch { exists = false; }
  if (!exists) {
    try {
      await mkdirAsync(h, { recursive: true, mode: 0o700 });
    } catch { /* 已存在时不改权限，与 Python 版一致 */ }
    if (process.platform !== "win32") {
      try { await chmodAsync(h, 0o700); } catch { /* Windows 没有 POSIX 权限位 */ }
    }
    try {
      // 首写 wx 排他（第 45 批口径同同步版）：并发首启只有一个建文件，
      // 另一个拿到 EEXIST 后落到下面读对方建好的那份。
      await writeFileAsync(path, JSON.stringify(DEFAULT_CONFIG, null, 2), { encoding: "utf-8", flag: "wx", mode: 0o600 });
      return cfg;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") {
        /* 只读目录时返回默认配置即可 */
        return cfg;
      }
      // 并发首写已建好：继续往下读那份。
    }
  }
  try {
    // 第 46 批：大小上限先于解析（畸形大文件不拖垮启动）。
    if ((await statAsync(path)).size > MAX_CONFIG_BYTES) {
      process.stderr.write("警告：config.json 超过 1MB 上限，本次按默认配置运行；原文件未改，请检查后修复\n");
      return cfg;
    }
    const saved: unknown = JSON.parse(await readFileAsync(path, "utf-8"));
    applySavedConfig(cfg, saved);
  } catch (err) {
    process.stderr.write(`警告：config.json 损坏（${err instanceof Error ? err.message : String(err)}），本次按默认配置运行；原文件未改，请修复或删除后重建\n`);
  }
  return cfg;
}

/**
 * 写回 config.json（只写 provider/model 等设置，绝不写 Key——与 Python 版一致）。
 * @deprecated 第 97 批建双生、第 98 批切 async 调用方（36 处）；同步版仅剩
 * 5 处同步版保留兼容（114/115 起生产全切 async 双生）：
 * budgetCli.budgetMain、configCli.handleConfig、modeCli.handleMode、
 * reconciler.writeSettings、gateway.applySettings——守卫见
 * tests/node/test-batch98-saveconfig-async.test.ts。
 */
export function saveConfig(home: string, patch: Record<string, unknown>): void {
  // 第 42 批：原 config 损坏时拒绝覆盖写——否则一次改设置就把默认+patch
  // 写回，用户原配置不可恢复。先修好或删掉损坏文件再保存。
  const existing = configPath(home);
  if (existsSync(existing)) {
    try {
      JSON.parse(readFileSync(existing, "utf-8"));
    } catch {
      throw new Error("config.json 已损坏，拒绝覆盖保存（原文件保留）；请修复或删除后重试");
    }
  }
  const cfg = loadConfig(home);
  // 第 46 批：patch 里的原型污染键先滤掉，Object.assign 不许改 cfg 原型。
  stripProtoKeys(patch, 0);
  // 嵌套 patch 不做深合并（第 45 批评估后保留顶层浅合并）：有调用
  // 方靠「整节重写、省略字段」表达删除（如 peerCard 省略
  // public_url/visible_circles 即清除），深合并会把已删字段从旧
  // 配置里复活。改嵌套节的调用方须整节带上（现有调用方均如此）。
  Object.assign(cfg, patch);
  // 原子写（第 45 批）：tmp+fsync+rename，耐久档 sync（低频用户
  // 配置，见 fsyncCoalesce 选档）——旧直写在崩溃/断电时可能把
  // config.json 截成半份，损坏回默认会放宽安全设置。
  atomicWriteFileSync(configPath(home), JSON.stringify(cfg, null, 2) + "\n", { durability: "sync", dirMode: 0o700 });
}

/**
 * saveConfig 的 async 等价（第 97 批）：损坏拒绝覆盖（文案逐字一致）、
 * loadConfigAsync 合并、原型污染键过滤、顶层浅合并（整节重写语义）、
 * 原子写耐久档 sync 口径与同步版逐字一致，IO 走 fs/promises。
 * 损坏 fail-closed：原文件存在但读不了/解析不了（非 ENOENT）一律按
 * 损坏拒绝覆盖，绝不拿默认+patch 整本写回；不存在才走首写合并。
 * 同步版保留兼容。
 */
export async function saveConfigAsync(home: string, patch: Record<string, unknown>): Promise<void> {
  const existing = configPath(home);
  try {
    JSON.parse(await readFileAsync(existing, "utf-8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw new Error("config.json 已损坏，拒绝覆盖保存（原文件保留）；请修复或删除后重试");
    }
    // 不存在：loadConfigAsync 首写默认后再合并 patch（同同步版）。
  }
  const cfg = await loadConfigAsync(home);
  stripProtoKeys(patch, 0);
  Object.assign(cfg, patch);
  await atomicWriteFileAsync(configPath(home), JSON.stringify(cfg, null, 2) + "\n", { durability: "sync", dirMode: 0o700 });
}

/** 明文 http:// 只允许本机地址（与 Python 版 plaintext_http_error 一致）。 */
export function plaintextHttpError(name: string, baseUrl: string): string | null {
  const url = (baseUrl || "").trim();
  if (url.toLowerCase().split("://", 1)[0] !== "http") return null;
  let host = "";
  try { host = (new URL(url).hostname || "").replace(/\.$/, "").toLowerCase(); } catch { host = ""; }
  if (PLAINTEXT_HTTP_HOSTS.has(host)) return null;
  return `provider ${name} 的 base_url 使用了明文 http:// 且不是本机地址（${url}），API Key 会随请求明文传输；请改用 https://，http:// 只允许本机地址（localhost、127.0.0.1、::1）。`;
}

/** 内置预置 + config["custom_providers"] 合并；非法自定义条目抛 ValueError 式错误。 */
export function getProviderPresets(config?: Record<string, unknown> | null): Record<string, ProviderPreset> {
  const presets: Record<string, ProviderPreset> = {};
  for (const [name, preset] of Object.entries(PROVIDERS)) presets[name] = { ...preset };
  const cfg = config ?? {};
  const custom = (cfg["custom_providers"] as Record<string, unknown>) ?? {};
  if (!custom || typeof custom !== "object" || Array.isArray(custom)) {
    throw new Error("custom_providers must be an object");
  }
  for (const [name, entry] of Object.entries(custom)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Custom provider ${name} must be an object`);
    }
    const e = entry as Record<string, unknown>;
    const baseUrl = e["base_url"];
    const defaultModel = e["default_model"];
    if (!baseUrl || typeof baseUrl !== "string") throw new Error(`自定义 provider ${name} 的配置里缺少 base_url`);
    if (!defaultModel || typeof defaultModel !== "string") throw new Error(`Custom provider ${name} needs default_model`);
    const scheme = baseUrl.trim().toLowerCase().split("://", 1)[0];
    if (!baseUrl.includes("://") || (scheme !== "http" && scheme !== "https")) {
      throw new Error(`Custom provider ${name} base_url must start with http:// or https://`);
    }
    const err = plaintextHttpError(name, baseUrl);
    if (err !== null) throw new Error(err);
    presets[name] = {
      baseUrl,
      defaultModel,
      envKey: (e["env_key"] as string | null) ?? null,
      connector: (e["connector"] as string | null) ?? null,
      allowedHosts: [...((e["allowed_hosts"] as string[]) ?? [])],
      models: [...((e["models"] as string[]) ?? [])],
      ...(typeof e["strict_tools"] === "boolean" ? { strictTools: e["strict_tools"] } : {}),
    };
  }
  return presets;
}

export function knownProviderNames(config?: Record<string, unknown> | null): Set<string> {
  return new Set(Object.keys(getProviderPresets(config)));
}

export type KeySource = "env" | "vault" | "file" | "connector" | "none" | "local";

/**
 * 顶层 config.model 对某个 provider 是否生效：只有 config.provider 就是它、
 * 且这个模型名不是“别家内置 provider 的模型”（比如首次启动写进 config.json
 * 的默认 deepseek-flash）时才用。否则返回 null，由 provider 自己配置的
 * default_model 生效——自定义 provider 不再必须在顶层再写一遍 model。
 */
export function configModelFor(
  cfg: Record<string, unknown>,
  providerName: string,
  presets?: Record<string, ProviderPreset>,
): string | null {
  const model = typeof cfg["model"] === "string" ? cfg["model"].trim() : "";
  const cfgProvider = (typeof cfg["provider"] === "string" && cfg["provider"]) || "deepseek";
  if (!model || cfgProvider !== providerName) return null;
  let all: Record<string, ProviderPreset>;
  try { all = presets ?? getProviderPresets(cfg); } catch { all = { ...PROVIDERS }; }
  const own = all[providerName];
  if (own && (own.models ?? []).includes(model)) return model;
  if (own && own.defaultModel === model) return model;
  for (const [other, preset] of Object.entries(PROVIDERS)) {
    if (other === providerName) continue;
    if ((preset.models ?? []).includes(model) || preset.defaultModel === model) return null;
  }
  return model;
}

/** 某个 provider 实际会用的模型名（显示用）：生效的顶层 model > provider 自己的默认模型。 */
export function effectiveModelFor(cfg: Record<string, unknown>, providerName: string | null | undefined): string | null {
  if (!providerName) return typeof cfg["model"] === "string" ? cfg["model"] : null;
  let presets: Record<string, ProviderPreset>;
  try { presets = getProviderPresets(cfg); } catch { return typeof cfg["model"] === "string" ? cfg["model"] : null; }
  return configModelFor(cfg, providerName, presets) ?? presets[providerName]?.defaultModel ?? null;
}

export interface ResolvedProvider {
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string | null;
  auth: "cli" | "env" | "connector" | "none";
  connectorName: string | null;
  allowedHosts: string[];
  keySource: KeySource;
  /** Key 是否已就绪（env/vault 里有，或本地 provider 不需要 Key，或连接器可用）。 */
  hasKey: boolean;
  envKey: string | null;
  preset: ProviderPreset;
}

export function resolveProvider(opts: {
  home: string;
  config: Record<string, unknown>;
  providerName?: string | undefined;
  model?: string | undefined;
}): ResolvedProvider {
  const cfg = opts.config;
  const name = opts.providerName || envVar("PROVIDER") || (cfg["provider"] as string) || "deepseek";
  const presets = getProviderPresets(cfg);
  if (!(name in presets)) {
    throw new Error(`Unknown provider: ${name}. Available: ${Object.keys(presets).sort().join(", ")}`);
  }
  const preset = presets[name]!;

  // 模型解析：显式 > NYRA_MODEL > 配置（同 provider 时）> 预置默认。
  // 配置里的模型若与当前 provider 不符且不在当前 provider 已知模型里，丢掉它。
  let resolvedModel: string | undefined = opts.model;
  if (resolvedModel !== undefined) {
    const presetModels = preset.models ?? [];
    if (
      cfg["provider"] !== name &&
      resolvedModel === cfg["model"] &&
      presetModels.length > 0 &&
      !presetModels.includes(resolvedModel)
    ) {
      resolvedModel = undefined;
    }
  }
  if (resolvedModel === undefined) resolvedModel = envVar("MODEL");
  if (resolvedModel === undefined) {
    resolvedModel = configModelFor(cfg, name, presets) ?? preset.defaultModel ?? undefined;
  }

  if (preset.auth === "cli") {
    if (!resolvedModel) throw new Error(`Provider ${name} needs a model`);
    return {
      name, baseUrl: preset.baseUrl || `cli://${name}`, model: resolvedModel,
      apiKey: null, auth: "cli", connectorName: null,
      allowedHosts: [...(preset.allowedHosts ?? [])],
      keySource: "local", hasKey: true, envKey: null, preset,
    };
  }

  let baseUrl: string;
  if (name === "custom") {
    baseUrl = envVar("BASE_URL") ?? "";
    if (!baseUrl) throw new Error(name === "custom" ? "Custom provider 需要 NYRA_BASE_URL" : `自定义 provider ${name} 的配置里缺少 base_url`);
  } else {
    baseUrl = preset.baseUrl ?? "";
  }
  const scheme = (baseUrl || "").trim().toLowerCase().split("://", 1)[0];
  if (!baseUrl.includes("://") || (scheme !== "http" && scheme !== "https")) {
    throw new Error(`Provider ${name} base_url must start with http:// or https://`);
  }
  const httpErr = plaintextHttpError(name, baseUrl);
  if (httpErr) throw new Error(httpErr);
  if (!resolvedModel) throw new Error("Custom provider needs NYRA_MODEL");

  const envKey = preset.envKey;
  let apiKey: string | null = envKey ? (process.env[envKey] ?? null) : null;
  apiKey = apiKey || envVar("API_KEY") || null;
  const connectorName = preset.connector ?? null;
  let keySource: KeySource = "none";
  if (apiKey !== null) {
    keySource = "env";
  } else if (envKey !== null && connectorName === null) {
    // 本地加密密码箱回退（无连接器时才读箱；绝不弹密码提示）。
    const fromVault = getCredential(envKey, opts.home);
    if (fromVault) {
      apiKey = fromVault;
      keySource = "vault";
    }
  }
  // 界面（首次引导 / 设置 → 模型）保存的 Key：密码箱已解锁时在密码箱里，否则在 keys.json（0600）。
  // 连接器 provider 在 Node 侧没有凭证注入，所以用户在界面里填了 Key 也照样用上。
  if (apiKey === null && envKey !== null) {
    const fromVault = connectorName !== null ? getCredential(envKey, opts.home) : null;
    if (fromVault) {
      apiKey = fromVault;
      keySource = "vault";
    } else {
      const fromFile = getFileKey(envKey, opts.home);
      if (fromFile) {
        apiKey = fromFile;
        keySource = "file";
      }
    }
  }
  let auth: ResolvedProvider["auth"];
  if (apiKey !== null) auth = "env";
  else if (connectorName !== null) auth = "connector";
  else if (envKey !== null) auth = "env";
  else auth = "none";
  if (connectorName !== null && apiKey === null) keySource = "none";
  if (name === "ollama") { keySource = "local"; auth = "none"; }

  return {
    name, baseUrl, model: resolvedModel, apiKey, auth, connectorName,
    allowedHosts: [...(preset.allowedHosts ?? [])],
    keySource, hasKey: apiKey !== null || auth === "none" || name === "ollama",
    envKey, preset,
  };
}

/**
 * 兜底链（用户定的安全红线：默认关闭）。
 * 开关优先级：显式 enabled 参数 > NYRA_FALLBACK 环境变量 > config fallback_enabled > 默认 false。
 * 链顺序：显式 chainOverride 参数 > NYRA_FALLBACK_PROVIDERS 环境变量 > config fallback_providers > 默认 [deepseek, xai, ollama]。
 * 允许列表就是 fallback_providers：只切列表里的；显式空列表 = 无兜底。
 * CLI provider 绝不参与兜底（既不当目标、也不从它身上切）；未知名字跳过并报 stderr。
 *
 * 缺口 5：chainOverride 是该 agent 自己的备用链（群聊机器人的
 * fallback_providers）；每 agent 的显式 opt-in 就落在这里——机器人
 * 传自己的 enabled/chainOverride，null = 沿用全局配置（老行为不变）。
 */
export function resolveFallbackChain(
  config: Record<string, unknown>,
  primary: string,
  enabled?: boolean,
  chainOverride?: string[] | null,
): string[] {
  let on: boolean;
  if (enabled !== undefined) {
    on = enabled;
  } else {
    const envFlag = envVar("FALLBACK");
    if (envFlag !== undefined) {
      on = !["0", "false", "no", "off"].includes(envFlag.trim().toLowerCase());
    } else {
      const raw = config["fallback_enabled"];
      on = typeof raw === "string"
        ? !["0", "false", "no", "off"].includes(raw.trim().toLowerCase())
        : raw === true;
    }
  }
  if (!on) return [primary];

  const presets = getProviderPresets(config);
  if (presets[primary]?.auth === "cli") return [primary];

  let chainNames: string[];
  if (chainOverride !== undefined && chainOverride !== null) {
    chainNames = [...chainOverride];
  } else if (config["fallback_providers"] === undefined || config["fallback_providers"] === null) {
    chainNames = ["deepseek", "xai", "ollama"];
  } else if (!Array.isArray(config["fallback_providers"])) {
    // 第 46 批：非数组不崩（旧代码展开数字/对象直接抛 TypeError）——
    // 警告 + 回默认链；loadConfig 已先拦一道，这里管直传 config 的调用方。
    warnConfigOnce(`fallback-shape:${typeof config["fallback_providers"]}`,
      "警告：fallback_providers 不是数组，本次按默认兜底链 [deepseek, xai, ollama] 运行");
    chainNames = ["deepseek", "xai", "ollama"];
  } else {
    chainNames = config["fallback_providers"].filter((x): x is string => typeof x === "string");
  }
  const envChain = envVar("FALLBACK_PROVIDERS");
  if (envChain !== undefined && (chainOverride === undefined || chainOverride === null)) {
    chainNames = envChain.split(",").map((p) => p.trim()).filter(Boolean);
  }

  const known = knownProviderNames(config);
  const names = [primary];
  const skipped: string[] = [];
  const skippedCli: string[] = [];
  for (const n of chainNames) {
    if (known.has(n) && !names.includes(n)) {
      if (presets[n]?.auth === "cli") { skippedCli.push(n); continue; }
      names.push(n);
    } else if (!known.has(n)) {
      skipped.push(n);
    }
  }
  if (skipped.length) console.error(`兜底允许列表里跳过了未知 provider：${skipped.join(", ")}`);
  if (skippedCli.length) console.error(`兜底允许列表里跳过了 CLI provider（不进兜底链）：${skippedCli.join(", ")}`);
  return names;
}

/**
 * 缺口 5：对话中途手动换模型的允许列表——主 agent 换模型只能切到这些
 * 服务商。口径与兜底链的“允许列表”是同一份（primary + fallback_providers，
 * 未知名字与 CLI provider 照样跳过），但不受 fallback_enabled 开关影响：
 * 手动换是用户当场点的显式动作，不是静默自动切换；开关只管“触顶时
 * 自动换不换”。显式空 fallback_providers 时列表只剩 primary。
 */
export function resolveSwitchAllowlist(
  config: Record<string, unknown>,
  primary: string,
): string[] {
  return resolveFallbackChain(config, primary, true);
}

export function listProfiles(config?: Record<string, unknown> | null): string[] {
  const cfg = config ?? {};
  const profiles = cfg["profiles"];
  if (!profiles || typeof profiles !== "object" || Array.isArray(profiles)) return [];
  return Object.keys(profiles).sort();
}

export function resolveProfile(
  profileName?: string | null,
  config?: Record<string, unknown> | null,
): { provider: string; model: string | null; mode: string } {
  const cfg = config ?? {};
  const base = {
    provider: (cfg["provider"] as string) || "deepseek",
    // 顶层 model 只在它属于当前 provider 时生效（见 configModelFor）：
    // 自定义 provider 不再被首次启动写进去的默认 deepseek-flash 盖掉。
    model: configModelFor(cfg, (cfg["provider"] as string) || "deepseek"),
    mode: (cfg["mode"] as string) || "auto",
  };
  const name = profileName || envVar("PROFILE") || (cfg["profile"] as string | undefined);
  if (!name) return base;
  const profiles = (cfg["profiles"] as Record<string, unknown>) ?? {};
  if (!profiles || typeof profiles !== "object" || !(name in profiles)) {
    const available = profiles && typeof profiles === "object" ? Object.keys(profiles).sort().join(", ") : "";
    const hint = available ? ` Available: ${available}` : "";
    throw new Error(`Unknown profile: ${name}.${hint}`);
  }
  const prof = profiles[name] as Record<string, unknown>;
  if (!prof || typeof prof !== "object") throw new Error(`Profile ${name} must be an object`);
  const merged = { ...base };
  for (const key of ["provider", "model", "mode"] as const) {
    if (prof[key]) merged[key] = prof[key] as never;
  }
  return merged;
}

export interface SandboxSettings {
  backend: string;
  sandboxId: string | null;
  template: string;
  timeout: number;
  // mode/allowNet：config 或 NYRA_SANDBOX_MODE/ALLOW_NET，默认 workspace-write/断网。
  mode: string;
  allowNet: boolean;
  /** 第156批：config.sandbox_policy 原样透传，解析校验在 sandbox.resolveSandboxPolicy。 */
  policy?: unknown;
}

export function resolveSandbox(
  config?: Record<string, unknown> | null,
  backend?: string | null,
  sandboxId?: string | null,
  template?: string | null,
  timeout?: number | null,
): SandboxSettings {
  const cfg = config ?? {};
  // config.enforced 优先（锁了沙箱就不能被 config 改成 local）；环境变量仍最高，供排障。
  const chosen = backend || envVar("SANDBOX") || ((effectiveValue(cfg, "sandbox") as string | undefined)) || "auto";
  if (!(VALID_SANDBOXES as readonly string[]).includes(chosen)) {
    throw new Error(`Invalid sandbox backend: ${chosen}. Valid backends: ${VALID_SANDBOXES.join(", ")}`);
  }
  const modeRaw = envVar("SANDBOX_MODE") || ((effectiveValue(cfg, "sandbox_mode") as string | undefined)) || "workspace-write";
  if (!(VALID_SANDBOX_MODES as readonly string[]).includes(modeRaw)) {
    throw new Error(`Invalid sandbox_mode: ${modeRaw}. Valid modes: ${VALID_SANDBOX_MODES.join(", ")}`);
  }
  const allowNetEnv = envVar("SANDBOX_ALLOW_NET");
  const allowNet = allowNetEnv !== undefined
    ? ["1", "true", "yes", "on"].includes(allowNetEnv.trim().toLowerCase())
    : (cfg["sandbox_allow_net"] as boolean | undefined) === true;
  let resolvedTimeout = timeout ?? null;
  if (resolvedTimeout !== null && (!Number.isInteger(resolvedTimeout) || resolvedTimeout < 1 || resolvedTimeout > 86400)) {
    resolvedTimeout = null;
  }
  if (resolvedTimeout === null) {
    const envTimeout = envVar("E2B_TIMEOUT");
    if (envTimeout !== undefined && /^\d+$/.test(envTimeout.trim())) {
      const parsed = Number(envTimeout.trim());
      if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 86400) resolvedTimeout = parsed;
    }
  }
  if (resolvedTimeout === null) {
    const cfgTimeout = cfg["e2b_timeout"];
    resolvedTimeout = typeof cfgTimeout === "number" && Number.isInteger(cfgTimeout) && cfgTimeout >= 1 && cfgTimeout <= 86400
      ? cfgTimeout
      : 3600;
  }
  return {
    backend: chosen,
    sandboxId: sandboxId || envVar("E2B_SANDBOX_ID") || (cfg["e2b_sandbox_id"] as string) || null,
    template: template || envVar("E2B_TEMPLATE") || (cfg["e2b_template"] as string) || "base",
    timeout: resolvedTimeout,
    mode: modeRaw,
    allowNet,
    policy: cfg["sandbox_policy"],
  };
}

export function validateMode(mode: string): string {
  if (!(VALID_MODES as readonly string[]).includes(mode)) {
    throw new Error(`Invalid mode: ${mode}. Valid modes: ${VALID_MODES.join(", ")}`);
  }
  return mode;
}
