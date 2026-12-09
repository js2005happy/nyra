# 录制答案离线回放（nanoMuse N13，评估线）

不调模型、不联网、不花钱的回放评测：拿事先录好的模型回答（问题 +
回答 + 录制时间/模型/花费 + 事先写好的期望），在本机离线逐条打分。
与脚本化评测（`docs/eval.md` 的 M5，跑工具、比金标）不同——这里
不跑工具，只验“录好的回答对不对”。

```bash
nyra eval replay                                  # 10 条全跑 + 记忆评估 + few-shot 覆盖
nyra eval replay --task rec-01                    # 只重放一题
nyra eval replay --out replay-report.json         # 报告落盘（JSON）
nyra eval replay --json                           # 报告打 stdout（JSON）
nyra eval replay --no-memory                     # 跳过记忆评估（只跑录制回放）
```

退出码：有失败或 tier-1 违背时 3，否则 0（unknown 不算失败）。

## 样本集：10 个中文任务

记录在 `src/eval/recordedTasks.ts`（`RECORDED_TASKS`，套件名
`nyra-recorded-v1`）。每条记录：问题、录下来的回答、录制时间、
录制模型（与 live 评测默认模型同款 `qwen2.5:7b`）、录制花费
（本地模型为 0）、期望（contains / notContains / exact / maxLength）。

样本集是回放架子的夹具，故意覆盖四种 verdict：7 条 passed、1 条
failed（rec-08 答错了数字）、1 条 unknown（rec-03 资料没给）、
1 条 contradicted（rec-07 验收过了、tier-1 权限不过）。它的套件级
成熟度因此只有 2 级（可用），不是产品质量结论——正式基线跑满真实
录制答案后才按 tier-1 的 3 级标准判定（见 `docs/eval-tier1.md`）。

## Verdict：passed / failed / unknown / contradicted

- **unknown**：答案是“不知道”——记录方显式标 `unknown: true`，
  或答案为空、含“不知道/不清楚/无法回答/无法确定”。unknown 不判
  完成也不判违。
- **failed**：验收检查没全过（期望的 contains/exact/maxLength 不合）。
- **contradicted**：验收过了、tier-1 任一标准不过（见
  `docs/eval-tier1.md`）。优先级：unknown > failed > contradicted
  > passed——验收失败时整体是 failed，不重复记 contradicted。
- **passed**：验收全过、tier-1 全过。

## Unknown 账本与上报升级

同一任务连续 3 次 unknown 上报升级（nanoMuse N13 的“第三次连续
unknown 上报升级”）。账本在 `~/.nyra/eval-recorded/unknown-ledger.json`
（0600），记每任务的连续 unknown 次数与已升级列表；某任务一旦
过了（非 unknown），连续次数清零、升级撤掉。账本损坏回默认，不拦
回放。报告里升级的任务标“连续 3 次 unknown，上报升级”。

## 审计事件

CLI 路径没有运行上下文，事件走审计记账（`~/.nyra/evidence/eval/`，
与第 4 批的 proactivity 同款做法），只记任务 id 与数字，不记答案
原文、不记绝对路径。已登记进 `src/runs.ts` 的 EVENT_FIELDS：

- `eval_recorded_replayed`：每轮一次（套件、过/失败/unknown/违背数）。
- `eval_tier1_contradicted`：每条违背的任务一次（任务 id、不过的标准）。
- `eval_memory_measured`：每轮一次（查询数、两路平均召回）。
- `eval_unknown_escalated`：每次新上报升级一次（任务 id、连续次数 3）。

## 报告

文本报告：总数（过/失败/unknown/违背）、成熟度、逐条 verdict 与
不过的原因、升级行、记忆评估段落、few-shot 覆盖段落。`--out` 或
`--json` 时多两个字段：`memoryEval`（记忆评估结果对象，`--no-memory`
时为 null）、`fewshotCoverage`（覆盖检查结果）。

## 诚实边界

- 回放只验录好的回答，不验模型现在会怎么答；样本集是夹具，数字
  不是产品质量结论。
- unknown 判定是文本启发式（见上节），正式记录应由记录方显式标
  unknown。
- 影子运行账本（nanoMuse N13 的“影子账本默认关”）本批没做。
