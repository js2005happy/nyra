# 跨设备 Hub

> 第 3 批（Mika P13 + nanoMuse 第 1 件 + Poki 设备租约/回起始 App + Mika P8）。
> 只做核心侧：设备注册、task 信封、审批回原设备、`@设备名` 指派、
> Remote control 开关、设备租约、回起始 App、定时任务回原会话的回执。
> 第 10 批补上跨设备传输（WebSocket 中继，见下）：任务能真正发到对方
> 设备上，做完结果回传；审批请求能发给对方，决定回传到提问的设备。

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
nyra hub send <任务 id>                       重发一条留在账本里的任务
nyra hub result <任务 id> <done|failed|stopped> <结果摘要>  标记收到的任务已出结果
nyra hub approve <审批 id> <allow|deny>       决定一张待批卡
nyra hub card <审批 id> <allow|deny|stop>     决定一张锁屏审批卡
nyra hub remote <设备名|id> <on|off>          Remote control 开关
nyra hub relay [--port N] [--host 127.0.0.1|0.0.0.0]  起一个中继（前台，Ctrl+C 停）
nyra hub connect <ws://主机:端口> --as <设备名>  连上中继（前台，收任务、回结果）
```

## WebSocket 传输层（第 10 批）

中继 + 每台设备一条出站 WebSocket（nanoMuse N1 的拓扑，只借思路不抄
代码）。实现用 Bun 原生 WebSocket（`Bun.serve` 服务端 + 全局
`WebSocket` 客户端，沿用 `src/videoCall.ts` 信令的写法），不引新依赖。

```bash
# 家里电脑上起中继（默认只绑 127.0.0.1，端口 18790）
nyra hub relay
# 局域网里另一台设备要连：中继改绑 0.0.0.0（明文，只在可信网络用）
nyra hub relay --port 18790 --host 0.0.0.0

# 每台设备连上中继（--as 的名字须先在这台机器上注册；连上后自动记到
# ~/.nyra/hub-relay.json（0600），之后 nyra hub task 会用这个地址发）
nyra hub connect ws://192.168.1.10:18790 --as "我的 vivo"

# 派任务：先记本地账本，再尝试发过去；对方在线就确认收到
nyra hub task @我的vivo 帮我查一下天气
# 对方不在线时任务留在账本（queued），上线后重发
nyra hub send <任务 id>
# 对方处理完，在对方那台设备上回结果（结果经中继回传到请求方账本）
nyra hub result <任务 id> done "今天晴，3°C"
```

规则：

- **hello 只认注册表**：设备必须先在中继那台机器上 `nyra hub register`
  注册过，hello 里报的名字对不上就拒绝并明说原因。
- **按名字认人**：设备 id 是每台机器注册时随机生成的，各机账本里的
  id 对不上号；名字（`@设备名` 那个键）是用户在每台机器上都登记过
  的同一个，帧里的 from/to、hello 的名字都是名字，id 只留在各机本地
  账本与运行事件里。不要在两台机器上用同一个名字同时连中继——中继按
  名字路由，会两边都收到。
- **中继只做路由**：帧按 `to`（名字）转给目标设备，不存任务内容、不做决策；
  帧是 JSON 文本，64 KiB 上限，校验不过回 error 帧。
- **两端账本对得上**：任务与审批跨设备透传时沿用发送方的 id
  （`task_id` / `approval_id`），接收方记账时 `fromDevice` 记发送方；
  幂等（turn_id + 目标设备）与 15 分钟上限不变。
- **结果与决定回传**：`nyra hub connect` 会话盯着本地账本，收到的任务
  终态了（done/failed/stopped/timeout）就把结果发回发送方；从别处来
  的审批在本机被决定了，就把决定发回提问的设备。重启会话时，启动前
  已终态的任务不再重发结果。
- **审批请求**：发起审批时可指定通知对象（`requestHubApproval` 的
  `notifyDevice`），会话会把请求发给那台设备；对方决定后决定回传。
- **送达如实报**：`nyra hub task` / `send` 等对方的 `task_received`
  回执（10 秒）；对方不在线、中继连不上、回执超时都明说，任务留在
  账本里，不假装已送达。
- **心跳**：客户端每 30 秒发 ping，中继 90 秒没收到就当对端掉了，
  在线状态翻回离线；客户端 10 秒没收到 pong 就断开、不自动重连，
  掉线明说，让用户重连（重连不丢账本）。
- **安全边界**：默认只绑回环；局域网模式全程明文 `ws://`，只在可信
  网络里用；没有公网中继、没有 TLS。鉴权靠注册时生成的设备 token
  （注册表只存哈希，`hello` 帧带 token、中继校验；旧注册无哈希时
  回环允许无凭证并警告、非回环一律拒绝）；但明文链路上 token 与
  任务内容都看得见，`nyra hub connect` 连非回环明文地址、relay 绑
  `0.0.0.0` 时都会先在 stderr 警告。任务内容只在两端账本里，
  不在中继落盘。

## 手机帧（第 11 批）

手机端（Kotlin 服务 + Capacitor 桥 + 启动器页里的 hub 客户端）走同一条
中继收发 `phone_request` / `phone_response` 帧（64 KiB 上限、JSON 文本，
与任务帧同一套路由：按设备名字转给目标设备）。

- **电脑 → 手机**：`screen.read`（读一次屏）、`action.run`（点按/输入/
  滑动/按键/开 App/截图）、`selfcheck`（兼容性自检）、`handover.request`
  （告诉手机“这一步须用户接手”，启动器页弹横条）。`phone_request` 的
  开关在帧的 `kind` 字段上，`payload` 只装参数；回执是 `phone_response`
 （`ok` + `result` 字符串，调用方自校验）。
- **手机 → 电脑**：`pair.confirm`（填 6 位码确认配对）、`handover.done`
  （用户点“我做完了”）、`service.status`（无障碍服务开没开 + 机型心跳）。
  `nyra hub connect` 会话里接这些帧：码对上才推进到 `paired`、记
  `phone_pair_completed` 事件；错码、过期码回绝，不抛错、不拖垮会话。
- **快照帧上限**：快照最多 150 个元素（`PHONE_SNAPSHOT_MAX_ELEMENTS`），
  再多手机端先截——超了帧就超 64 KiB，中继直接拒收。
- **原文只进帧**：`type` 动作的输入文本只进帧，不进账本、事件与日志；
  快照里的密码框只报“有个密码框”，验证码只报“有验证码”。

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
| `hub_relay_started`（第 10 批） | 中继起起来时（主机名、端口） |
| `hub_peer_connected`（第 10 批） | 一台设备连上中继时 |
| `hub_peer_disconnected`（第 10 批） | 一台设备从中继断开时（同一设备还有别的连接在时不发） |
| `hub_connected`（第 10 批） | 本机连上中继时（设备 id、主机名，不记完整 URL） |
| `hub_task_sent`（第 10 批） | 任务一次发送的结局（送达与否如实记；目标记本机账本里的设备 id） |
| `hub_task_received`（第 10 批） | 收到任务帧、记进本地账本时（发送方记名字，见上“按名字认人”） |
| `hub_approval_sent`（第 10 批） | 审批请求发给对方设备时（目标记本机账本里的设备 id） |
| `hub_approval_received`（第 10 批） | 收到审批请求、记进本地账本时（发送方记名字） |

注意：运行记录写入时会对长 token 状字符串脱敏（32 字符以上记成
`[已隐藏]`），设备 id、任务 id、审批 id 这类 UUID 状字段读回来是
`[已隐藏]`——这是系统自带的隐私保护，事件本身只证明“这件事发生过”，
不靠 id 字段做跨记录关联。

## 已知限制

- 设备在线状态是中继连接状态（连着就是在线），不是实时心跳之外的探测；
  局域网断网后最长 90 秒才翻回离线。
- 租约只在单机账本里有效，多实例同时跑会冲突——传输层接通后由中继
  统一管（本批未做，中继只路由帧、不管租约）。
- 定时任务回原会话只记回执，不推送。
- 断开不自动重连：掉线就明说，让用户重连；重连不丢账本。
- 没有 TLS（鉴权有：设备 token，见上「安全边界」）：明文链路上
  token 与任务内容都看得见，只在回环或可信局域网里用；不要把
  中继暴露到公网，跨公网须自备 `wss://`（TLS）中继。
- 手机端（Kotlin）已接中继（第 11 批）：`phone_request` / `phone_response`
  帧走同一条中继按名字路由；但 Kotlin 在这台虚拟机上没编过、真机联调
  没做，首次真机构建与配对须用户在真机上做。
