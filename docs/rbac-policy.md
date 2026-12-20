# RBAC 矩阵 / 审批策略 / 工作流断点调试（第 140 批）

新叶模块 `src/rbacPolicy.ts`（零依赖，只做判定与状态结构）。
审计背景：`orgs.ts` 只有 admin/member/viewer × read/write/manage
粗动作（`canOrg`），无资源级矩阵；审批无金额/风险分级策略；
workflow 有 interrupt 人机回环，无断点/单步调试状态。

## 角色权限矩阵

- 角色 `viewer/member/admin/owner`（owner 为机主伪身份，口径同
  `ORG_OWNER_IDENTITY`），资源 10 类（org/members/bots/memory/
  tasks/workflows/billing/settings/audit/plugins），动作
  read/write/execute/approve/manage。
- `DEFAULT_PERMISSION_MATRIX`：viewer 全只读且不碰 billing/audit；
  member 读写业务资源、可执行，不碰成员/账单/设置/插件管理；
  admin 全资源（billing 只读+审批，付款仍机主）；owner 全有。
- `canDo(role, resource, action)` 单点判定，未知角色/资源/动作
  一律拒绝并明示原因，不默认放行。
- `validatePermissionMatrix` 校验自定义矩阵：未知/重复、单调性
  （低角色有而高角色没有）、manage/approve 无 read，逐条报问题。
- `validateRoleAssignment` 防提权：须 members/manage，授予角色
  不得不低于自身（admin 授 admin 须 owner），owner 不可授予。
- `checkTenantAccess` 租户边界：跨组织一律拒绝（admin 也不例外），
  资源无组织归属拒绝，只有机主可跨租户。

## 审批策略（金额/风险分级）

- `evaluateApproval({amountUsd, risk, spends})` 取命中规则的最高
  要求：critical 须 owner；high 须 admin 双人；金额 ≥$1000 须
  owner、≥$100 须 admin、≥$10 须 member；medium 须 member；
  low 小额免批。
- 金额未知（`amountUsd: null`）且涉及花钱：未知不等于零，
  至少 admin 批。
- `validateApprovals` 校验决定组：quorum 按人去重、角色须达标、
  默认不可自批。

## 工作流断点/单步调试

- `createWorkflowDebug(stepIds, breakpoints)` 建状态（步骤不重复、
  断点须是已有步骤，上限 500 步）。
- `shouldPauseBefore`：断点命中停；stepping 模式每步停。
- `advanceDebug` 纯函数状态机：continue/step_once（只放行一步、
  走完自动停）/pause（记断点命中）/step_done/toggle_breakpoint；
  终态再操作、非当前步 step_done 明示抛错。
- `debugStateFromState` 状态往返校验，坏状态明示抛错。

## 诚实边界

- 本批只落 core 判定与状态结构：未接网关/CLI/工作流运行器，
  矩阵未替换 `canOrg` 现行判定，审批策略未接真实付款/工具审批，
  断点未接运行器暂停点——组织级多租户与可视化调试未通，
  不假装已通。本地守卫 6 项（假数据）。
