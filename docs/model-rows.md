# 每任务模型行（第 5 批，nanoMuse N12）

nanoMuse 给每类任务各配一行模型（Chat / Operating the screen /
Making pictures / Making clips），每行各自选模型、各自记账。Nyra 照
这个思路做四行，只做“选模型与归属”，不做 nanoMuse 那种“失败一次就
点一下换一家云再跑一次”的按钮——自动兜底默认关、只用户开，行只是选
模型与归属，不换跑道。

## 四行

| 行 | 说明 | 没配时 |
|---|---|---|
| `chat` | 对话（默认行，Bot 与 CLI 任务都走这行） | 回落到默认 provider |
| `operating` | 操作屏幕（Hands / 手机操作） | 回落到 chat 行的模型 |
| `pictures` | 作图 | 不可用，不硬凑 |
| `clips` | 剪片 | 不可用，不硬凑 |

## 配置

`config.json` 的 `models.rows` 一节，值是 `"provider:model"`：

```json
{ "models": { "rows": { "chat": "deepseek:deepseek-flash", "operating": "deepseek:deepseek-chat" } } }
```

配错的值（不是 `"provider:model"` 格式）不抛错，按没配处理：
chat/operating 回落到 auto，pictures/clips 报不可用。`nyra models rows`
列四行各自用的模型与来源（config 指定 / 自动跟随 / 未配置）。

解析在 `src/modelRows.ts`（`resolveModelRow` / `listModelRows`）。
默认 provider 拿不到（没配 provider）时 chat/operating 行同样报不可用，
不编一个模型出来。

## 成本归属

- 调用方在记账时把行传进 `UsageLedger.recordDelta` 的第 8 个参数
  （只认四行名字，其他值按未归属处理）。不知道行的调用方不传，记为
  未归属行，不事后猜。
- `nyra cost --show` 在按模型汇总之外再加一段“按模型行”，只汇总记了
  row 的行；JSON 里是 `monthly.by_row`（不传时字段不存在，旧契约不变）。
- 任务开始时记一条 `task_model_row` 运行事件（`task_id`、`row`、`model`），
  有运行目录时写它的 `events.jsonl`，没有时写 `evidence/model-rows/` 下
  的证据文件（`recordTaskModelRow`）。Bot 的任务在 `runRealAgent` 开始
  时记 chat 行；行解不出来（没配模型）就不记。

## 新运行事件

登记在 `src/runs.ts` 的 `EVENT_FIELDS`：

- `task_model_row` [task_id, row, model]

## 测试

`tests/node/test-model-rows.test.ts`：行解析（config/auto/不可用/配错
回落/没默认 provider）、任务归属事件（evidence 回落、文件内容）、按行
汇总（只汇总记了 row 的行、跨月排除、没计价的行金额为 null 不写 0）、
cost JSON 的 `by_row`、以及 `nyra models rows` 的输出。
