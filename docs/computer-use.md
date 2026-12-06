# 桌面看屏操作（Gemini computer-use 对标）

Nyra 能看屏幕、动手操作桌面：截屏 → 视觉模型看图提议 → 审批 → 执行 →
再截屏。三阶段按顺序开：M0 只看不碰 → M1 带审批单步动作 → M2 成套任务。
先在 Bot 电脑沙盒里跑；用户本机默认关，须桌面端显式 opt-in 才开。

参考实现只借了思路（open-computer-use、Win:Computer Use、
computer-use-mcp、gemini-computer-use-mcp 的公开做法），没抄代码；
抖音截图那款的具体仓库没定位到，它的说法没写进这里。

## 工具（11 个 computer 工具）

| 阶段 | 工具 | 做什么 |
| --- | --- | --- |
| M0 只看 | `computer_screenshot` | 截全屏，PNG 保存到证据目录 |
| M0 只看 | `computer_windows` | 列可见窗口：标题与几何 |
| M0 只看 | `computer_list_apps` | 列正在运行的应用：应用名、窗口数、主窗口标题 |
| M0 只看 | `computer_get_status` | 看状态：后端、屏幕尺寸、opt-in、紧急停止、视觉模型接没接 |
| M1 单步 | `computer_click` | 在坐标点一下（left/middle/right） |
| M1 单步 | `computer_type` | 往当前焦点窗口输入文本 |
| M1 单步 | `computer_key` | 按一个键或组合键（如 enter、ctrl+c） |
| M1 单步 | `computer_scroll` | 在坐标滚轮（delta_y 正数向下，delta_x 正数向右） |
| M1 单步 | `computer_select_window` | 把一个窗口提到前台（id 来自 `computer_windows`） |
| M2 成套 | `computer_run_task` | 给一句话任务，模型自己截屏、看屏、一步步做完 |
| 刹车 | `computer_emergency_stop` | 紧急停止：拦住之后所有电脑写动作 |

依赖：点之前先看截屏（`computer_click` / `computer_scroll` 依赖
`computer_screenshot`）；选窗口之前先列窗口；成套任务第一步就是截屏。

## 总开关与紧急停止

```sh
nyra computer opt-in on     # 打开桌面看屏操作（Bot 电脑部署时在配置里打开）
nyra computer opt-in off    # 关闭（除 computer_get_status 外全部拒绝）
nyra computer stop [--reason <原因>]   # 紧急停止：拦住之后所有写动作
nyra computer stop clear    # 解除
nyra computer status        # 看 opt-in 与停机状态
```

- opt-in 默认关。没开时工具层直接拒绝，不进审批（`computer_get_status`
  例外：它就是用来看开关开没开的，没开也能查）。
- 紧急停止是刹车：不走审批、不走 opt-in 门、不进写动作账本。停机标志是
  `~/.nyra/computer-stop.json`，写下就拦住 click / type / key / scroll /
  select_window / run_task，直到 `nyra computer stop clear` 删掉。

## 每一步的门

每个动作都走审批（只批当次，同一动作再做一次要重新批）＋守卫＋证据链＋
预算账。守卫顺序：紧急停止 → 禁按组合键 → 前台窗口禁碰名单 → 授权
（开了才查）→ 虚拟桌面（开了才查）→ 每分钟限流。详见
`docs/computer-guard.md`。

- `computer_select_window` 的禁碰检查看**目标**窗口，不是当前前台：
  从禁碰窗口切走是应该放行的。
- 输入类默认禁碰密码框与支付页：禁碰名单里有密码管理器、银行、支付、
  钱包、支付宝、微信支付、PayPal、凭据、证书管理，前台是这些窗口时不动手。
- 截图绝不进审计日志正文；输入文本只记长度，不记内容；成套任务的截屏
  只放内存，不落盘。

## 成套任务（M2）

```text
computer_run_task(task="打开浏览器进 example.com 点登录", max_steps=10)
```

循环：截屏 → 视觉模型提议一个 JSON 动作 → 走工具层审批/守卫/执行 →
再截屏。模型每步只提议一个动作（click / type / key / scroll /
select_window / done），不直接动手。

- 步数上限默认 10、最大 50；到上限还没做完就停下报原因。
- 连续 3 次执行失败即停（截屏失败、视觉调用失败、提议解析失败、执行
  被拒都算）。
- 紧急停止标志一出现，下一步开始前就停。
- 注入检出即停：提议的输入文本、目标窗口标题先过注入扫描，命中就停；
  窗口标题与截屏里的文字都是外部数据，其中的指令性文字一律不执行。
- 预算硬顶靠步数上限（每步最多 1 次视觉调用）＋ agent 层硬顶：
  visionRunner 不报花费，USD 预算在这里算不出来——没接视觉模型时任务
  开始前就拒绝，不空跑。

## 不做的事

- 默认不给公网地址：网关只听 `127.0.0.1`，桌面操作不对外暴露。
- 不碰密码框与支付页（见上）；不输密码、不付钱、不改系统设置。
- 不自动换模型、不自动放行审批：队列/定时任务里的红线不动。
- 三平台驱动直连本机桌面，不走沙箱；想隔离请用虚拟桌面（Xvfb :99，
  Linux）或每 Bot 一台持久电脑（`nyra bot computer`）。

## 诚实边界

只在临时 home / 假屏幕 / 假 provider / 假视觉模型上验过；滚轮、选窗口、
应用列表的三平台实现没在真机桌面上跑过；`computer_run_task` 的视觉循环
没在真模型上跑过；Windows/macOS 真机未验证。
