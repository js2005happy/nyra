# 手机技能学习环、决策器与 Hands

> 第 3 批（Poki 第 5/6 件 + Mika P11 + nanoMuse 第 2 件）。
> 只做核心侧：技能记录与复用、中途决策器（本地 + Jev）、Hands 硬货。
> 真机操作通道未接通时，这些都只在本地账本与测试里跑。

## 技能学习环

任务做完后，把“每一步实际碰到的东西”存成一条技能，供下次同类任务
复用（Poki 技能学习环 + Mika P11 demo 转技能）。

### 记什么

每步记的是碰到的控件——角色、标签、标识、坐标（`recordSkillStep`），
**不记“第几步”**。步骤号是死的，控件是活的；界面一变，步骤号就错，
控件还能再找。

- 输入变参数：打字的内容存成参数 `{{text_1}}`（`parameterizeSkillText`），
  不把用户打的字写死进技能。
- 安全字段的文本不存：密码框里打了什么，技能里只记“这里有个密码框”
  （label 留空）。
- 技能文件 `~/.nyra/phone-skills.json`（0600，原子写）；笔记
  `~/.nyra/phone-skill-notes.json`（0600）。
- 运行事件（第 8 批）：技能保存成功时发 `phone_skill_saved`
 （走证据账本 `evidence/phone-skills/`，一次写盘——独立运行每条
  多次 fsync，200 条上限的测试会因此超时；只记技能 id、App、步数）。
  `phone_skill_stale` 在第 14 批已接上——多步任务循环
  （`src/phoneTaskLoop.ts`）执行技能时卡住计数写回磁盘，连续两次
  卡住、技能刚变 `stale` 的那一刻发一次（只记技能 id、卡住次数），
  循环立即停下、不执行剩余步骤；过期技能起跑即拒绝，不重发。

### 过期与锁定

- 连续两次卡住，技能过期（`stale`），不再推荐，直到重新存过
  （`noteSkillStall` / `noteSkillSuccess`：成功一次清零）。
- 锁定的技能不能改（用户亲手锁的才改不了）。
- 上限：**200 条技能 / 50 条笔记**（Poki 的 caps）；满了先删旧的再存。

### 老办法

卡住时先用技能里记的老办法（`findSkillFix`）：上次卡在这儿时怎么
过去的。成功的新办法写回技能（`addSkillFix`），下次卡住先用它。
见下面的“中途决策器”。

### finish 建议

`finish` 时多步任务（≥2 步）建议存成技能（`suggestSaveSkill`），
单步的不用。

## 中途决策器

卡住时怎么办，先后顺序是死的（Poki 中途决策器 + Mika P11）：

1. **先用技能里记的老办法**：上次卡在这儿时怎么过去的。
2. 没有老办法，**再让小模型在屏幕选项里决策**（`Decider` 接口）。
3. 模型给的选项，**置信度 ≥ 0.6 且边际 ≥ 0.15** 才执行；不够就问用户，
   绝不猜。
4. **预算**：每步最多 2 次决策，每轮最多 5 次；超了就停下来问用户。

`decideWithSkillFirst(skill, input, decider, budget)` 把这四步包在一起：
有老办法直接用（source `skill-fix`，置信度记 1.0）；没有老办法再问
模型；模型结果不够格、预算用完、没有决策器，都返回 null——调用方问
用户，不猜。

运行事件（第 8 批登记、第 14 批接上）：多步任务循环卡住调决策器时，
决策成功、正要执行选中选项前发 `decider_used`（只记选项 id、置信度、
来源；老办法路径也发，`source: "skill-fix"` 与 `"model"` 区分；返回
null 不发）；选中选项执行成功、且 `addSkillFix` 确实新增一条办法并
写回磁盘后发 `decider_fix_saved`（只记技能 id、选项 id；只来自模型
路径，去重后不重发）。纯函数本身仍不发事件。

选项由读屏快照里的控件生成（`optionsFromSnapshot`：id + 可见文字，
无文字的控件不进选项）。

### LocalDecider（测试与无模型时用）

按规则挑选项——label 含“下一步 / 确认 / 继续 / 确定”的优先，没有就
选第一个。置信度与边际固定给 0.8 / 0.3，只是为了让流程跑通，
**不代表它真“看懂”了屏幕**。

### Jev 决策器（TypeSafe skill 的首个落地）

把“小模型在屏幕选项里决策”接到 TypeSafe Jev 上（`src/jevDecider.ts`）：

- 一个 **Choice** 问题：屏幕选项当 criteria，Jev 选一个，带校准概率；
- 一个 **Noul** 问题陪跑：有没有哪个选项真正合适（Choice 永远会选一个，
  所以必须配 Noul 问“有没有合适的”——TypeSafe skill 的做法）；
- 置信度 ≥ 0.6 且边际 ≥ 0.15 才执行；Noul 说没有合适的，直接返回 null。

请求按 2026-12-09 拉到的 `api.typesafe.ai/openapi.json` 写成：

```http
POST https://api.typesafe.ai/v1/systemone
Authorization: Bearer <TYPESAFE_API_KEY>
```

```json
{
  "model": "jev-latest",
  "state": "任务：…\n卡住的步骤：…",
  "questions": {
    "pick": { "type": "choice", "instructions": "…", "criteria": { "<选项id>": "<标签>" } },
    "fits": { "type": "noul", "instructions": "给出的选项里有没有真正能继续完成任务的？" }
  }
}
```

响应解析：Choice 答案含 `choice` / `confidence` / `probabilities`
（边际 = 最佳概率 − 次佳概率），Noul 答案含 `noul` 概率。

**状态（重要）：live 路径只留接口，不接通。**

- 没有 `TYPESAFE_API_KEY` 时 `createJevDecider` 返回 null，调用方不许
  在没 key 的情况下假装有个决策器。
- 本批没有任何生产代码调用 `createJevDecider`；第一次 live 调用须用户
  给 key 并批测试预算，且先说明发什么数据（发的是：任务目标 + 卡住的
  步骤 + 屏幕选项的文字，不含密码、不含验证码、不含屏幕截图）。
- 请求体与响应解析按 OpenAPI 规范写成，但 live 没跑过，第一次接通时
  须先用小预算实测再启用。

## Hands 硬货

### 四档阶梯

从便宜到贵，从安全到冒险（nanoMuse Hands 的四档阶梯）：

1. **API/CLI/MCP**——有接口就用接口。
2. **认证抓取**——带登录态抓数据。
3. **应用内浏览器**——在 App 里开网页。
4. **屏幕（最后手段）**——实在没别的办法才碰屏幕。

`decideHandsRung` 选最低可用的档。爬阶梯前先说明为什么要爬
（`ladderClimbNote`：这一档为什么不够、下一档贵在哪 / 险在哪）。

运行事件（第 8 批）：`hands_tap_refused` 在第 12 批已接上（操作循环
tap 前验目标，验不过拒绝并记事件）；`hands_rung_used` 仍未发出——
`decideHandsRung` / `logHandsRung` 是纯函数，选档要的 API/抓取/
浏览器可用性信息循环里没有（手机通道只走屏幕这一档），没法真选，
第 12 批复查过仍是这样，不造假。第 15 批再复查：`decideHandsRung`
在 `src/` 里仍无调用方（只有测试调），手机多步任务循环（第 14 批）
执行的是已存技能的屏幕动作、同样不做选档；web 抓取/浏览器/手机
是模型分别选的工具，系统没有一处在四档之间真选。发出条件不变：
先有同一任务的 API/抓取/浏览器可用性探测与真选档调用方，再在
选定那一刻发事件；在此之前硬记 `rung: "screen"` 是造假。
第 26 批收尾复查：结论不变（`decideHandsRung` 在 `src/` 仍无
调用方）；同批给全部已注册事件加了守卫测试
（`test-event-registry-guard`），`hands_rung_used` 与
`sentinel_grant_revoked` 是仅有的两个已知未发出例外，原因逐项
写在测试里；以后新登记事件没接发出点，守卫直接红。

### 独立 Hands 视觉模型行

Hands 读屏用单独的模型配置，**temperature 0**（nanoMuse Hands 的
temperature 0）。

- 解析顺序：显式指定的 Hands 模型 → 聊天模型本身（能看图就直接用）
  → 中继推荐的 gui 模型；都看不见就返回 null——宁可明说读不了，
  也不让盲模型猜屏幕。
- **盲模型绝不读屏**：判定复用 `src/vision.ts` 的 `supportsVision`，
  不硬编码模型名。DeepSeek flash 看不见图，绝不让它读屏。
- 配置：`HandsModelConfig { model, temperature: 0, auto }`。

### 坐标信任

点按以设备上报的元素为准（`checkTapTarget`）：

- 只有坐标、没有元素支撑的点按——不行，先问。
- 元素存在，但坐标落在元素框外——不行，先问（坐标与元素对不上）。
- 目标文字命中敏感词（支付 / 转账 / 提交订单…）——不行，一律先问。

### 输入与提交分开

`type` + `submit` 拆成两步（`splitTypeAndSubmit`）：先打字，再单独提交。
提交那一步单独再过一遍审批，不把“打字”和“交出去”绑成一个动作。

## 已知限制

- 技能执行循环（第 14 批，`src/phoneTaskLoop.ts`）已接上：等目标出现、
  卡住计数、决策器、交接续跑都在核心侧跑通（假 bridge 验证）；
  真机操作通道未接通、真机联调没做，不声称已在真机上跑通。
  `submit` 步骤 v1 不支持（动作意向没有 submit 字段），循环起跑前
  预检拒绝；“边跑边学”（跑时记步骤、完事建议存技能）还没接进循环。
- Jev 决策器 live 没跑过，第一次接通须用户给 key + 批预算 + 小预算实测。
- Hands 阶梯的“认证抓取”与“应用内浏览器”两档还没实现（只有判定与
  记账），真机联调时按阶梯接。
- 坐标信任只认“元素存在 + 坐标在框里”，不做视觉二次确认（视觉确认
  是 Hands 视觉模型行的事，接通后补）。
