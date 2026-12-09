# 跨设备 Hub v1

> 第 3 批（Mika P13 + nanoMuse 第 1 件 + Poki 设备租约/回起始 App + Mika P8）。
> 只做核心侧：设备注册、task 信封、审批回原设备、`@设备名` 指派、
> Remote control 开关、设备租约、回起始 App、定时任务回原会话的回执。
> 跨设备传输（WebSocket 中继）不在本批，任务先记进本地账本，等传输层
> 接通后再发——`nyra hub task` 会明说这一点，不假装任务已经发过去了。

## 设计

Hub 是一台设备的中继，不是一台服务器：每台设备只跟中继保持一条出站
连接，中继只负责把帧路由到对端，不看任务内容。中继不存任务内容，
不做决策，只做路由。

## 设备注册

```bash
nyra hub register <名字> [phone|computer|browser|other]
nyra hub devices
```

- 设备名是 `@设备名` 指派的键：同名设备只更新、不重复建。
- 能力（`capabilities`）由设备自己上报，如 `screen`、`notify`、`approve`。
- 注册信息存在 `~/.nyra/hub-devices.json`（0600，原子写）。

## task 信封

```bash
nyra hub task <@设备名|设备id> <内容>
```

一个 task 信封包含：

- `conversation_id`：任务属于哪个会话（nanoMuse task 的 conversation）。
- `turn_id`：回合 id，幂等键的一部分。
- `target_device`：目标设备 id。
- `text`：任务内容（纯文本，不带凭证）。
- `start_app`：任务开始时设备所在的 App；做完回起始 App 用。
- `deadline_at`：创建时间 + **15 分钟**；过了就 timeout（nanoMuse task 的 15 分钟上限）。
- `status`：`queued / running / done / failed / timeout / stopped / busy`。

规则：

- **幂等**：同一个 `turn_id` + 同一个目标设备，第二次调用返回第一次建的
  那条，不重复派发。
- **busy**：目标设备已有未完成的任务时报 busy，不排队抢。
- **stop**：`stopHubTask` 叫停，待执行的动作全部作废，不排队、不续跑。
- **回起始 App**：任务做完，`return_to` = 开始时的 App，设备做完回起始 App。

任务记进 `~/.nyra/hub-tasks.jsonl`（0600，append-only；读时后一条覆盖
前一条，取最新状态）。

## 审批回原设备

审批在 A 设备上发起，决定要回到 A 设备上。`requestHubApproval` 记下
提问设备（`origin_device`），`decideHubApproval` 决定后，原设备可读到
结果：

```bash
nyra hub approve <审批 id> <allow|deny>
```

审批记进 `~/.nyra/hub-approvals.jsonl`（0600，append-only）。
已决定的审批不再改（第二次决定返回 null）。

## `@设备名` 指派

文本里的 `@设备名`（开头或句中）指派给那台设备：

```bash
nyra hub task @家里电脑 帮我看看今天的天气
```

找不到设备时不猜、不默认发给别人——直接报错，让用户先注册
（`nyra hub register`）。

## Remote control 开关

```bash
nyra hub remote <设备名|id> <on|off>
```

关了的设备**只回 `info`**（查状态、读已有的东西），不执行任何动作。
`nyra hub task` 派给关了的设备时直接拒绝，并提示先打开。

## 设备租约

一个设备同时只租给一个会话（Poki 设备租约）：

- `acquireHubLease`：已有未过期的租约且不是同一个会话，拿不到（返回 null）；
  同一个会话重复拿，返回同一条租约。
- 租约上限 **15 分钟**，与任务上限一致；过期自动释放。
- `releaseHubLease`：用完释放。

## 定时任务回原会话（Mika P8）

定时任务加 `conversation_id` 字段：任务从哪个会话派出来，跑完后结果
要回到这个会话。

```json
{ "name": "早报", "prompt": "汇总", "every_seconds": 3600, "conversation_id": "conv-abc" }
```

- `conversation_id` 是会话 id（字符串，不超过 200 字符）；不指定时行为不变。
- 跑完后结果带 `conversation_id` 回来，并记进回执账本
  `~/.nyra/schedule-returns.jsonl`（0600，append-only）。
- **只做记录与回执，不做跨端推送**——把结果真正推送回原会话是 hub
  传输层的事，本批不做。

## 锁屏审批卡

见 `docs/sentinel.md` 的“锁屏审批卡”一节：不用打开 App 就能批
（允许 / 拒绝 / 停止），等最多 115 秒。

```bash
nyra hub card <审批 id> <allow|deny|stop>
```

## CLI

```bash
nyra hub                                    状态（设备、待批、待办任务）
nyra hub status                               同上
nyra hub devices                              列出已注册设备
nyra hub register <名字> [kind]               注册一台设备
nyra hub task <@设备名|设备id> <内容>          给一台设备派个任务
nyra hub approve <审批 id> <allow|deny>       决定一张待批卡
nyra hub card <审批 id> <allow|deny|stop>     决定一张锁屏审批卡
nyra hub remote <设备名|id> <on|off>          Remote control 开关
```

## 运行事件（第 8 批已接线）

以下事件在对应函数里真实发出（独立运行记录，`nyra runs show` 能查到；
只记声明的字段，不记正文、不记绝对路径、不记秘密）：

| 事件 | 发出点 |
| --- | --- |
| `hub_device_registered` | 新设备注册成功时（同名再注册只更新，不重复发） |
| `hub_task_created` | 任务新建时（幂等重建不重复发） |
| `hub_task_finished` | 任务做完（done）或叫停（stopped）时 |
| `hub_approval_requested` | 向原设备发审批请求时 |
| `hub_approval_decided` | 原设备决定审批时（已决定的再决不发） |
| `hub_lease_acquired` | 新租约拿到时 |
| `hub_lease_released` | 租约释放成功时 |
| `schedule_returned` | 定时任务跑完、每条回执记账时（没会话 id 的任务不记、不发） |

注意：运行记录写入时会对长 token 状字符串脱敏（32 字符以上记成
`[已隐藏]`），设备 id、任务 id、审批 id 这类 UUID 状字段读回来是
`[已隐藏]`——这是系统自带的隐私保护，事件本身只证明“这件事发生过”，
不靠 id 字段做跨记录关联。

## 已知限制

- 跨设备传输（WebSocket 中继）没写：`nyra hub task` 只记本地账本，
  任务还没发到对方设备上。
- 设备在线状态是本地账本里的记录，不是实时心跳。
- 租约只在单机账本里有效，多实例同时跑会冲突——传输层接通后由中继
  统一管。
- 定时任务回原会话只记回执，不推送。
