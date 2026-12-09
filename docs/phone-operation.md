# 手机操作（Mika 想法批第 1 批：地基）

本批只做核心侧的地基：操作协议 + 只读读屏（M1 的核心侧）+ 手机守卫 +
CLI 形态。手机端（Kotlin 无障碍服务、Capacitor 插件桥）一个字都没写，
真机联调没做。完整对照见 `research_notes/nyra-mika-parity-20261208.md`。

## 现在能用什么

```sh
nyra phone               # 当前状态
nyra phone status        # 当前状态
nyra phone screen        # 读一次当前屏（M1 只读）
nyra phone stop [原因]   # 一键全停
nyra phone stop clear    # 解除停机
nyra phone setup         # 打印用户侧配对清单
```

`nyra phone screen` 现在一定会报“手机未连接”——手机端操作通道（无障碍
服务 + 内置助手）还没有，这是诚实的状态，不是 bug。假桥只在测试里用，
CLI 绝不拿假桥当真屏。

## 操作协议（`src/phone.ts`）

- **信封**：请求/响应 JSON 形态（`schema_version`、`type`、`request_id`、
  `at`、`payload`）。类型：`screen.read` / `action.run` /
  `handover.request` / `stop`。
- **快照**：`PhoneScreenSnapshot`（当前 App 包名 + 显示名、display：
  `main | background`、元素树：bounds（物理像素）、文字、能不能点、
  是不是密码框/输入框；截图只记 SHA-256 指纹，不记图本身）。桥回来的
  快照先校验（版本号、bounds 在屏幕内、元素 ≤500 个、指纹是 64 位十六
  进制），不合法就拒收、不猜。
- **动作意向**（只做数据类型 + 校验，不执行；执行是 M2 的事）：`tap /
  swipe / type / key / open-app / screenshot`。坐标必须来自快照里的元素
  bounds 或视觉模型，不凭空猜；`type` 只记文本长度，带原文就拒绝；
  每个动作有 `action_id` 幂等键。
- **交接请求**：登录 / 验证码 / 支付等只该用户做的事，App 移到主屏幕请
  用户做完再交还，交还后按 `resumeCheckpoint` 复核再继续。Nyra 不读短信
  验证码（Mika 的“直接读写手机数据”含短信验证码，Nyra 不借这条）。
  第 3 批补了交接 Done 环（`src/approval.ts`，详见 `docs/sentinel.md`）：
  交接后等用户点 Done，最长 10 分钟；Done 后重截图，并告诉模型“用户
  接手了一会，再看一遍”；10 分钟没点 Done 就作废；密码框输入自动变交接，
  别替用户输密码。
- **同 App 串行锁**：一个 App 同时只许一个任务；后一个等前一个；一个
  任务同时只持一把锁，换 App 先放旧锁——互相等不会发生；锁过期 5 分钟
  自动放；等锁上限 3 分钟，超了直接拒绝。
- **配对状态机**：`unpaired → code-shown → paired → helper-connected →
  accessibility-on → ready`，存在 `~/.nyra/phone.json`。本批只读状态，
  写状态是配对批的事；文件不存在或损坏都按“未设置”处理，不编造已配对。

## M1 只读读屏（`src/phoneScreen.ts`）

流程：总开关检查 → 桥状态 → 桥读屏 → 校验快照 → 守卫检查（禁碰的屏不
读）→ 撞上登录/验证码/支付页时不传内容、改发交接请求 → 清洗 → 记活动
账本 + 运行事件。

- **桥接口** `PhoneBridge`（`status()` / `readScreen()`）：真机传输以后
  接。本批两个实现：`NotConnectedPhoneBridge`（CLI 默认用它）和
  `FakePhoneBridge`（测试用）。
- **清洗**：密码框只报“有个密码框”，验证码只报“有验证码”，卡号打码
  （复用 `redactScreenText`，另加手机版两条规则）；输入文本只记长度。
- **运行事件**（已登记进 `src/runs.ts` 的 EVENT_FIELDS）：
  `phone_screen_read`（App、元素数、打码种类，不含屏幕文字原文）、
  `phone_handover_requested`（原因、App）、`phone_guard_refused`（动作、
  App、原因）。

## 手机守卫（`src/phoneGuard.ts`，照 `computerGuard.ts` 的结构）

- **默认禁碰 App**：支付宝、银行类、钱包类、各家密码管理器（包名或显示
  名子串匹配）。微信本身不在禁碰名单里——禁的是支付流。
- **默认禁碰页**：锁屏密码、账号与安全、恢复出厂设置页。支付/登录/验证
  码页不在这里——撞上它们走交接请求，不是连读都不读。
- **默认禁做动作**：关机、重启、恢复出厂设置、清除应用数据、卸载 Nyra
  自己。**默认禁按键**：电源键。
- **限流**：每分钟最多 60 次写动作（电脑版同款数），超了直接拒绝。
- **活动账本** `phone-activity.jsonl`（0600，append-only）：时间、动作、
  目标 App、成没成、审批人；输入文本只记长度，标题截断 60 字。
- **总开关**：`nyra phone stop` 写 `phone-stop.json` 停机标志，停了之后
  任何待执行的动作全部作废，不排队、不续跑；`nyra phone stop clear` 解除。
- 守卫配置 `phone-guard.json`：机主可增删禁碰名单（默认项删要单独确认，
  CLI 增删是下一批）。

## 配对清单（须用户在手机上做，本批不假设已配好）

按顺序，做完一项打勾一项。任何一项没做，`nyra phone screen` 就报“手机
未连接”，不编造已连接。

1. 真机装 Nyra 手机端 0.5.15 并跑通局域网连接（APK 从没在真机上装过；
   先装上、连上家里电脑，同 Wi-Fi + 8765 + 6 位配对码，走不通就先停下来
   修这个）。
2. 开开发者选项：设置 › 关于手机 › 连点“版本号”7 次。
3. 开 USB 调试：开发者选项里打开；弹“允许 USB 调试吗？”点确定。
4. 开无线调试：开发者选项里打开；弹框勾“始终允许使用此网络”再点允许
   （新 Wi-Fi 上首次要亲手做一次）。
5. 配对（6 位码）：无线调试 › 使用配对码配对设备；配对窗口开着时码才有
   效，别切 App、别按返回、别锁屏。
6. 开 Nyra 无障碍服务：配对后助手自己开（Mika 的做法：先配对、助手拿到
   shell 身份后自己开无障碍，绕过侧载 APK 的“受限制的设置”灰开关）；
   自己手动开时，要先去应用信息页右上角 ⋮ › 允许受限制的设置。
7. vivo 保活四件套：后台耗电管理设“允许后台高耗电”、开自启动、最近任务
   里锁定 Nyra、别手滑点 i 管家清理。缺一项，无障碍服务可能几小时内被
   系统关掉。
8. 银行类 App 冲突实测：开着无障碍服务时，手机上的银行类 App 会不会拒绝
   运行；有冲突的先定：用时手动关服务，或加进禁碰名单。
9. （可选）装 Shizuku：无线调试配对走不通时的备用启动方式；重启后要先
   打开 Shizuku 再由 Nyra 重连。
10. （明确不做）Root：vivo 官方不给解锁，不做。

## 已知限制

- 本批只有核心侧协议 + 守卫 + 只读读屏的流程 + CLI 形态；手机端没写，
  真机联调没做；`nyra phone screen` 在真机通道接好之前一律报未连接。
- 快照里的耗时是事件时间戳相减，是观测值不是精确计时；截图只记指纹。
- 同 App 串行锁本批只有内存版 + 5 分钟过期；跨进程/跨设备的锁等守护
  进程落地后再做。
- 视觉定位接线待接（`describe_image` 已有，但模型暂不能直接看图）；
  M2 的点按目前只能靠元素树，游戏和 WebView 页动不了。
- 运行事件（第 8 批）：锁屏审批卡决定时发 `approval_card_decided`；
  `approval_bound` / `approval_recheck_failed` / `handover_done` /
  `handover_timeout` 仍未发出——`bindApproval` / `verifyApprovalBinding` /
  `markHandoverDone` / `checkHandoverTimeout` 是纯函数，没有运行时调用方
  （手机操作循环还没建起来），等循环接上后再发，不造假。
