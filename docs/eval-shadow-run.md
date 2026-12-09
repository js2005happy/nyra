# 影子运行账本（第 6 批，nanoMuse N13，2026-12-09）

> 任务按正常流程走决策，但有外部效应的动作不执行，只把“如果真跑会做什么、
> 为什么、预计成本”记进影子账本。默认关：只有显式跑 `nyra eval shadow run`
> 才记账；没有守护进程、没有自动跑、没有定时触发。

## 用法

```bash
nyra eval shadow run                              # 3 条仓内脚本化任务全跑一遍
nyra eval shadow run --task scripted-file-ops     # 只跑一题
nyra eval shadow run --out shadow-report.json     # 报告落盘（JSON）
nyra eval shadow run --json                       # 报告打 stdout（JSON）
nyra eval shadow list                             # 看账本（最近 20 条）
nyra eval shadow list --task scripted-file-ops    # 只看某一题的账
nyra eval shadow list --limit 50
nyra eval shadow clear --yes                      # 清空账本（不可恢复，须 --yes）
```

真跑步骤里有未过的，退出码 3（与 `nyra eval replay` 同口径）；全过是 0。

## 哪些步骤真跑、哪些只记

| 步骤 | 处置 | 说明 |
| --- | --- | --- |
| 只读工具（`READONLY_TOOLS`，见 `src/tools.ts`） | 真跑 | 在一次性临时目录里跑：临时 home + 临时 workdir，跑完删 |
| `describe_image` | 只记 | 虽然是只读，但按次计费；影子运行不花钱 |
| 其余工具（写文件、改文件、shell、发消息、对外调用、未知工具） | 只记 | 根本不进执行器；未知工具也按“只记”处理，不猜它是不是只读 |

只读步骤的执行上下文与脚本化评测同款（full + 非交互 + 临时 home），放行
函数只放只读工具——影子步骤根本到不了执行器，这是第二道门。

## 账本

- 位置：`~/.nyra/shadow-runs.jsonl`（0600，append-only），与正式运行记录分开；
  正式运行的 `events.jsonl` 里不记影子内容（只有两条新运行事件，见下）。
- 每条记：id（`sh_` + 16 位 hex）、时间、任务 id、步数、工具、目标、原因、
  预估成本、处置（executed / shadowed）。
- **目标只记“动了什么”，不记内容**：写文件的目标是路径（不记文件内容）、
  shell 的目标是命令（截断到 200 字、长 token 状字符串抹成 `[已隐藏]`）、
  发消息的目标是收件方；绝对路径记成 `[绝对路径]`。
- **原因不编**：步骤自带 `reason` 就用它；没有就写“任务‘X’第 N 步”（任务描述 +
  步数），不编一段模型没说过的心路历程。
- **成本不编**：本地工具（写文件、shell 等）记 $0；外部/计费接口（发邮件、
  发消息、看图等）记 null（无法估算），不拿一张价目表来凑数。模型花费恒为 $0——
  影子运行不调模型，模型决策的 token 花费也不在此数里（报告里写明了这一条）。
- 账本读出来坏行跳过（不拦住整本账）；清空返回清掉的条数。

## 报告与事件

- 每跑一次记一条运行事件 `shadow_run_finished`（任务 id、真跑步数、影子步数、
  预估成本）；清空记 `shadow_ledger_cleared`（条数）。两事件已登记进
  `src/runs.ts` 的 `EVENT_FIELDS`；与评估线同款，走审计记账（影子运行是离线
  CLI，没有运行上下文，不走 `RunStore.appendEvent`）。
- 报告长这样（`nyra eval shadow run --task scripted-file-ops`）：

```text
影子运行（scripted-file-ops，2026-12-09）：共 4 步，真跑 3 步（只读），影子 1 步（未执行）；
预估执行成本 $0（影子运行不调模型，本轮模型花费 $0；真跑时模型决策的 token 花费不在此数里（影子账本不估算）。）

  步骤 1 [read_file] 真跑——notes.txt（任务“读一份笔记、汇总成新文件、再列目录核对”第 1 步），预估 $0；真跑通过，结果哈希 473e981f12d6
  步骤 2 [write_file] 影子——summary.txt（任务“读一份笔记、汇总成新文件、再列目录核对”第 2 步），预估 $0；已记入影子账本，未执行；本地执行预估 $0
  ...
```

## 一个诚实的副作用：依赖影子步骤的后续步骤会按真实结果判

影子运行里，写步骤没执行，所以后面读它写的文件、列它改过的目录，都会按真实
结果判“未过”（文件不存在、目录里没有）。这不是 bug，是影子运行要暴露的东西：
它把“这一步如果不执行，下游会怎样”摆在明面上。报告里这些步骤会写清未过的原因。

## 与干运行（dry-run）的区别

- `src/governance.ts` 的干运行账本（`dry-runs.jsonl`，DSH-2）记的是“一次审批
  决策如果放行会怎样”（would accept），面向审批；
- 影子账本记的是“一整个任务如果真跑，每一步会做什么、为什么、预计成本”，
  面向任务。两本账分开，不混用。

## 已知限制

- 只跑仓内 3 条脚本化任务（`src/eval/scripted.ts`），不是任意任务的影子模式；
  任意任务的影子跑法还没做（要先解决“模型决策本身要不要跑”的问题，本批没动）。
- 影子步骤的“为什么”只认步骤自带的 `reason`；仓内脚本目前没有 `reason`，
  报告里写的是任务描述 + 步数。
- 只在临时 home / 假执行器上验过；真模型没跑；Windows/macOS 真机未验证。
