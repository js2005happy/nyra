# 模式与回放（Mika 想法批第 1 批）

## 具名模式：`nyra mode`

Nyra 原本只有四档审批模式（`--mode auto/full/creator/readonly`，默认 auto）。具名模式是给人看的名字，只包两档：

| 具名模式 | 底层审批模式 | 意思 |
|---|---|---|
| ask（默认） | auto | 花钱 / 对外发 / 删改先问，其余直接做 |
| autonomous | full | 低风险步骤不问；花钱 / 对外发 / 删改仍先问 |

```sh
nyra mode                  # 当前模式
nyra mode status           # 当前模式
nyra mode ask              # 切回 ask
nyra mode autonomous       # 切到 autonomous（显式 opt-in）
```

注意：

- 切换下一任务起生效（进行中的任务从下一步起用新模式）。
- creator 用户请用 `--mode creator` 另行指定，不走具名开关——切 ask 会把 creator 归一化为 auto。
- **autonomous 不是 Mika 的 Autonomous**：Nyra 在任何模式下都不自动花钱、自动对外发、自动删改。常问集里的工具（`gmail_send`、`slack_send`、`http_post`、`memory_forget`、`memory_delete`）在 full 下也先问，没人可问时直接拒绝。
- `shell` 不进常问集：它是通用逃生口，靠 denylist + 致命三元组 + 策略网关管。Nyra 没有专用的付钱工具，花钱经 shell / API 发生——这条边界目前靠上面三层守，不靠工具名。
- 每次切换都记一行审计：`~/.nyra/mode-history.jsonl`（`mode_override`，from/to/at）。

## 运行回放：`nyra runs`

```sh
nyra runs list             # 最近 20 条运行
nyra runs show <运行 id>   # 步骤回放：工具、成败、耗时 + 一行总结
```

回放只展示已有事件（`tool_start` / `tool_result` 配对）。参数原文不在事件里（只存单向指纹），回放里不重建、不猜；没结果的开始记“未完成”，没开始的结果记“只有结果”；耗时按事件时间戳相减，是观测值不是精确计时；超过 200 步只显示前 200 步。

## 花费拆分：`nyra cost --show`

`nyra cost --show` 现在多两段：近 7 天每日（token、花费、调用次数；有未计价的行会标“金额是下界”）和本月按模型汇总。`nyra cost --json` 的 `monthly` 里同样多了 `daily` 与 `by_model` 字段。账本里只有 model，没有 provider 字段——按模型聚合，不冒充 provider。
