// src/mcpReadTools.ts — 第 78 批：MCP 只读工具集与 grant scope
// 映射的单一真相（叶模块，不引任何本仓模块，friendGrants 与将来
// 的 mcp.ts 都可安全引用，不成环、不拉重图）。
//
// 第 77 批的映射表在 friendGrants 里是 Record<string, string[]>，
// 键、值与只读集的同步只靠测试守卫；本批把绑定搬进类型系统：
// - MCP_READ_TOOLS 是只读集的字面量元组，McpReadTool 由它派生；
// - 细 scope 映射用 satisfies Record<McpReadTool, `mcp:read:${string}`>
//   穷尽绑定：只读集加工具而漏登记细 scope → tsc 缺键报错；映射
//   多写不存在的工具 → tsc 多余键报错；细 scope 写错前缀 →
//   tsc 报错；两个工具共用一个细 scope → 下面的 distinct 断言
//   把类型收成 never、赋值报错；
// - MCP_READ_SCOPE_TOOLS 与 scope 清单都由这张映射派生，不再手写
//   第二份，粗 scope（旧 mcp:read）恒等于全部只读、细 scope 恒
//   只开它登记的那一个工具，配对不可能写反。
//
// 残余（登记）：src/mcp.ts 的 MCP_SERVER_TOOLS 仍是
// McpServerToolDef[]（name: string、write: boolean），类型里没有
// 字面量信息，本批又不动 mcp.ts，故「在 mcp.ts 新增只读工具而
// 漏登记本表」tsc 仍看不见——那一侧继续靠测试守卫（batch77/78
// 对 MCP_SERVER_TOOLS 只读集逐项比对），且 fail-closed 不变：
// 没登记进本表的工具 grant 永远调不到，不随只读集自动放大。
// 根治是让 mcp.ts 改引本叶（工具定义按 McpReadTool 标注），
// 待 mcp.ts 所在批次顺手做。

/** 对外 MCP 只读工具（与 src/mcp.ts 只读集一一对应，顺序即清单序）。 */
export const MCP_READ_TOOLS = ["search_memory", "query_evidence", "answer_question"] as const;
export type McpReadTool = (typeof MCP_READ_TOOLS)[number];

/** 旧粗 scope：向后兼容 = 全部只读工具（已签发 grant 不失效）。 */
export const MCP_READ_COARSE_SCOPE = "mcp:read" as const;

/**
 * 每个只读工具的细 scope（机主可只给子集，如只给 answer 不给
 * 记忆搜索）。satisfies 穷尽绑定见文件头：加工具漏登记、多写
 * 工具、前缀写错都在编译期报错。
 */
export const MCP_READ_FINE_SCOPE_BY_TOOL = {
  search_memory: "mcp:read:memory",
  query_evidence: "mcp:read:evidence",
  answer_question: "mcp:read:answer",
} as const satisfies Record<McpReadTool, `mcp:read:${string}`>;

export type McpReadFineScope = (typeof MCP_READ_FINE_SCOPE_BY_TOOL)[McpReadTool];
export type McpReadScope = typeof MCP_READ_COARSE_SCOPE | McpReadFineScope;

// 细 scope 不许重名：两工具共用一个细 scope 时 HasDuplicateScope
// 为 true、断言类型收成 never，下一行赋值即 tsc 报错（satisfies
// 本身查不出值重复，故补这一道）。
type HasDuplicateFineScope =
  false extends {
    [K in McpReadTool]:
      (typeof MCP_READ_FINE_SCOPE_BY_TOOL)[K] extends
        (typeof MCP_READ_FINE_SCOPE_BY_TOOL)[Exclude<McpReadTool, K>]
        ? false
        : true;
  }[McpReadTool]
    ? true
    : false;
const assertFineScopesDistinct: HasDuplicateFineScope extends false ? true : never = true;
void assertFineScopesDistinct;

/** 细 scope 清单（按 MCP_READ_TOOLS 顺序派生，不手写第二份）。 */
export const MCP_READ_FINE_SCOPES: readonly McpReadFineScope[] =
  MCP_READ_TOOLS.map((tool) => MCP_READ_FINE_SCOPE_BY_TOOL[tool]);

/** 全部 MCP 只读 scope（粗在前、细按工具序），grant scope 清单由此拼。 */
export const MCP_READ_SCOPES: readonly McpReadScope[] = [
  MCP_READ_COARSE_SCOPE,
  ...MCP_READ_FINE_SCOPES,
];

/**
 * scope → 能调的只读工具，由细 scope 映射派生：粗 scope = 全部
 * 只读，细 scope = 它登记的那一个工具。Record<McpReadScope, …>
 * 穷尽键集，派生构造保证每个键都有值（上面的 distinct 断言
 * 保证细 scope 不互相覆盖），故末尾的断言不是绕过检查。
 */
export const MCP_READ_SCOPE_TOOLS: Readonly<Record<McpReadScope, readonly McpReadTool[]>> =
  (() => {
    const out: Record<string, readonly McpReadTool[]> = {
      [MCP_READ_COARSE_SCOPE]: MCP_READ_TOOLS,
    };
    for (const tool of MCP_READ_TOOLS) {
      out[MCP_READ_FINE_SCOPE_BY_TOOL[tool]] = [tool];
    }
    return out as Record<McpReadScope, readonly McpReadTool[]>;
  })();

/**
 * 一条 grant 的 scope 清单能调的 MCP 只读工具（按 MCP_READ_TOOLS
 * 顺序去重）。未知/拼错的 scope（账本被手改、未来版本写回等）
 * 不贡献任何工具——fail-closed；scope 不是列表同样回空集。
 * 回空集 = 这条 grant 不能进 /mcp，调用方按无 scope 拒绝。
 */
export function mcpReadToolsForScopes(scopes: unknown): McpReadTool[] {
  if (!Array.isArray(scopes)) return [];
  const allowed = new Set<McpReadTool>();
  for (const s of scopes) {
    if (typeof s !== "string") continue;
    for (const tool of MCP_READ_SCOPE_TOOLS[s as McpReadScope] ?? []) allowed.add(tool);
  }
  return MCP_READ_TOOLS.filter((t) => allowed.has(t));
}
