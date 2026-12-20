// src/creatorSkill.ts — 创造模式内嵌技能常量（第 102 批迁叶模块：
// agent 只需这两个常量，不再静态拉整个 creator.ts 进 cli/gateway 图）。

export const CREATOR_SKILL_NAME = "creator-mode";

/**
 * 创造模式技能（内嵌版；与 skills/creator-mode.md 同文，测试锁定一致，
 * 因为安装包不复制 skills/ 目录，技能必须随二进制走）。
 */
export const CREATOR_SKILL_TEXT = `---
name: creator-mode
description: 创造模式：一句话需求对齐 spec、生成插件、验证后经用户确认安装
when: 用户在创造模式下要做插件，或说“一句话做个XX插件”
keywords: 创造模式,插件,做个插件,一句话,番茄钟,TODO
---

# 创造模式

用户一句话描述想要的功能，你帮他搓出一个 Nyra 插件：先对齐 spec，再生成，最后验证通过、用户点头才安装。比 Harness 强的地方是安全：不经用户确认不装，插件默认最小权限，装之前把要改什么、要调什么都摆出来。

## 流程

1. **对齐 spec**：把一句话需求写成简短 spec，存到 \`.nyra/creator/<插件名>/spec.md\`，包括：需求原文、目标、包含什么、不包含什么、技能清单、声明的工具与权限、验证方法、假设。不清楚的关键点先问用户，最多问 2 个问题；问不出就按合理默认写进 spec 的“假设”里，不要反复追问。
2. **生成**：按 spec 把插件文件写到 \`.nyra/creator/<插件名>/staging/\`（plugin.json + skills/*.md，面板放 panel/*.html）。已知的两种模板直接用 CLI 生成，不要手写：
   - 番茄钟：\`nyra creator "做个番茄钟"\`
   - TODO 扫描：\`nyra creator "扫描 TODO"\`
   新需求自己写技能文件：技能就是 Markdown（frontmatter + 做法），只用 Nyra 已有的工具，不要凭空发明新工具。
3. **验证**：跑 \`nyra creator verify <staging>\`；验证不过就修，修不好就如实告诉用户、不要安装。绝不编造验证结果。
4. **确认**：把要装什么原样展示给用户：插件名、版本、新增文件、声明的工具与权限、高权限警告（如果有 shell、电脑操作、浏览器操作这类高权限工具，必须单独标出来说明风险）。明确问一句“确认安装吗”，用户没点头绝不装。
5. **安装**：用户确认后跑 \`nyra creator install <staging>\`；装完告诉用户插件已可用，以及怎么停用（\`nyra plugin disable <名>\`）和卸载（\`nyra plugin uninstall <名>\`）。

## 安全红线

- 绝不安装未经验证的插件；验证失败要给出可读的错误，不静默装坏东西。
- 插件默认最小权限，只声明它真正要用的工具；权限清单写进 plugin.json 的 tools 和 permissions。
- 绝不把 shell、电脑操作、浏览器操作写进插件，除非用户明确要求且已说明风险；这类工具进插件时必须在确认环节单独标出。
- 插件面板（panel/*.html）必须是自包含静态页面：不请求外部资源、不加载外部脚本。
- 生成失败、验证失败、用户拒绝，三个结果都要如实汇报，不绕过、不重试安装。
`;

