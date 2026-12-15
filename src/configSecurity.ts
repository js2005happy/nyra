// src/configSecurity.ts — 配置里的"密钥"与"危险键"清单（导出/导入共用的唯一来源）。
//
// 拆成独立文件是为了让 configTransfer 与将来的 doctor 检查共用同一份规则，
// 避免"导出时剔除了、导入时又写回去"这类两边不一致的坑。

/** 沙箱后端清单（第 60 批从 sandbox.ts 挪来：config 只为这个常量
 * import sandbox 会把 seatbelt/windowsSandbox/resourceLimits 拖进
 * --help 快路径；sandbox.ts 改从这里 import 并 re-export）。 */
export const SANDBOX_BACKENDS: readonly string[] = ["auto", "local", "bwrap", "seatbelt", "jobobject", "e2b"];

/** 键名命中即视为密钥：导出时剔除，导入时忽略（绝不覆盖本机凭据）。 */
export const SECRET_KEY_RE = /(api[_-]?key|apikey|secret|token|password|passwd|credential|private[_-]?key|authorization|cookie|(^|[_-])auth([_-]|$)|pwd|passphrase|^key$|access_key|signing_key|session|dsn|webhook)/i;

/**
 * 原型污染键：任意深度出现都拒绝/过滤（第 46 批）。
 * `merged["__proto__"] = {...}` 会改合并结果的原型，`constructor`/`prototype`
 * 同理可劫持后续读数；导出侧不滤则键会静默丢失或污染本地对象。
 */
export const PROTO_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/**
 * 会削弱安全的配置键：导入时必须显式 `--allow-dangerous` 才接受。
 * 判断标准是"改它等于关掉某道防线"，而不是"它看起来危险"。
 * 第 46 批扩充：审计实证旧清单只有顶层 7 个，mode/mcp_servers/
 * custom_providers/verify_command/lsp/extra_writable_dirs/bot/peers/
 * pricing/budget 等放权类键不警告直接写入，等于导入一份配置就能
 * 换掉运行模式、挂上任意 MCP/语言服务器命令、改掉成本定价口径。
 * `enforced` 不在此列：它永不接受导入覆盖（见 configTransfer）。
 */
export const DANGEROUS_KEYS: readonly string[] = [
  "sandbox",            // 改成 local = 退出 OS 沙箱
  "sandbox_mode",       // 改成 danger-full-access = 放弃隔离
  "sandbox_allow_net",  // 放开联网
  "permissions",        // 可能把 deny 清空、把 Bash 全量放行
  "deny_read_globs",    // 清空 = 敏感文件可读
  "hooks",              // 关掉钩子 = 少一层拦截与审计
  "max_cost_usd",       // 删掉 = 没有成本硬顶
  "mode",               // 改成 full/creator = 放宽审批
  "mcp_servers",        // 挂任意本地命令当 MCP 服务器
  "mcp_enabled",        // 打开 MCP 服务器加载
  "mcp_server",         // 对外 MCP 服务开关与 allow_writes
  "custom_providers",   // 把请求与 Key 引到任意 base_url
  "verify_command",     // 任务收尾自动执行的命令
  "lsp",                // 语言服务器 command 同样是本地命令执行
  "extra_writable_dirs",// 工作目录之外的可写根
  "bot",                // owner/admins 白名单与渠道开关
  "peers",              // 对端协作开关与对端列表
  "pricing",            // 改单价 = 成本硬顶形同虚设
  "budget",             // strict_unknown_amount 关掉 = 算不出金额也继续花
  "disabled_tools",     // 清空 = 重新启用被禁用的工具
  "fallback_enabled",   // 打开模型自动兜底（换 provider）
  "fallback_providers", // 兜底允许列表本身
  "reviewer",           // 关掉独立审查层
  "verifier",           // 关掉验收门
  "features",           // 功能开关批量打开
  "profiles",           // profile 里可带 mode=full
  "connectors",         // 原生连接器开关（gmail 等）
  "smart_approvals",    // 智能审批口径
];
