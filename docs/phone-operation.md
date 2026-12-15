# 手机操作（Mika 想法批第 1 批：地基）

本批只做核心侧的地基：操作协议 + 只读读屏（M1 的核心侧）+ 手机守卫 +
CLI 形态。手机端（Kotlin 无障碍服务、Capacitor 插件桥）一个字都没写，
真机联调没做。完整对照见 `research_notes/nyra-mika-parity-20261208.md`。

第 11 批（见下“第 11 批：手机端 Android 核心”一节）补上了手机端：Kotlin
无障碍服务 + Capacitor 插件 + 手机端 hub 客户端 + 电脑发 6 位码、手机
确认的配对流程 + vivo 保活检测 + 兼容性自检。代码写完了、本地测试过了，
**Kotlin 在这台虚拟机上没编过（没 JDK / Gradle / Android SDK）、真机
联调没做**——没跑通真机之前，一律不说“已在真机上跑通”。

## 现在能用什么

```sh
nyra phone               # 当前状态
nyra phone status        # 当前状态
nyra phone screen        # 读一次当前屏（M1 只读；第 11 批起中继配好后走 hub 桥真读）
nyra phone stop [原因]   # 一键全停
nyra phone stop clear    # 解除停机
nyra phone setup         # 打印用户侧配对清单
nyra phone pair          # 第 11 批：电脑出 6 位码，等手机在 App 里确认（5 分钟）
nyra phone action <tap|swipe|type|key|open-app|screenshot> --app <包名> [--confirm]  # 第 11 批：不带 --confirm 只演练、不动手
nyra phone keepalive [confirm <id>]  # 第 11 批：vivo 保活四项核对 / 用户自认
nyra phone selfcheck     # 第 11 批：兼容性自检（只动自己的测试页 + 系统设置）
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

## 第 11 批：手机端 Android 核心（Kotlin 无障碍服务 + Capacitor 桥 + 配对 + vivo 保活）

只借 Mika 的思路（先配对再开无障碍、支付/登录/验证码页交回用户、同一
App 串行用、自检不打扰别的 App），不抄 Mika 代码、不装 Mika、不跑 Mika。

### Kotlin 无障碍服务（`mobile/android-src/`）

- `NyraAccessibilityService`（`dev.nyra.mobile`）：把节点树转成快照 JSON
  （包名、显示名、元素 bounds/文字/能不能点、是不是密码框/输入框；截图
  只记 SHA-256 指纹、不落盘），`dispatchGesture` 点按/滑动、`ACTION_SET_TEXT`
  输入、全局动作返回/主页/最近任务；自带守卫镜像（禁碰 App/页与核心侧
  `phoneGuard.ts` 的默认名单一致）与交接预判（`detectHandover` 同款）；
  密码框只报 `[密码框]`、不替用户输；自检跑在自己的测试页上。
- `NyraPhonePlugin`（Capacitor `@Plugin(name = "NyraPhone")`）：
  `getStatus / readScreen / runAction / runSelfcheck / getKeepaliveStatus /
  openAccessibilitySettings`，一律不在主线程跑。
- `NyraPhoneBridge`（进程内单例接线）+ `NyraSelfcheckActivity`（程序写出
  来的测试页：点按按钮、输入框、可滚动文字）。
- 生成的 `android/` 平台目录**不进仓库**；`mobile/scripts/sync-android-sources.sh`
  把源码 + 资源拷进 `cap add android` 生成的工程里、清单片段幂等插入。
  首次真机构建在有 Android SDK 的机器上跑 `./gradlew assembleDebug`。

### Capacitor 桥与 hub 客户端（`mobile/src/`）

- `nyra-phone-plugin.ts`：插件的 TS 契约（方法与 Kotlin 插件一一对应）。
- `phone-hub-client.ts`：手机端 hub 客户端（plain-JS 兼容写法，由
  `make-assets.ts` 原样内联进启动器页）：连 `ws://<网关主机>:18790`、
  hello 报 `kind: "phone"`；收 `phone_request`（`screen.read / action.run /
  selfcheck / handover.request`），发 `pair.confirm / handover.done /
  service.status`。通道默认关，用户在启动器页“手机操作”卡里亲手打开
  才连（选择记 localStorage，只在之前开过时才自动重连）。
- 启动器页新增“手机操作”卡（服务状态、中继状态、手机/电脑名、配对码
  输入、开关、自检按钮）与交接横条（原因 + 人话 + “我做完了”按钮）。

### 配对（第 1 批清单的第 5–6 项改走电脑出码）

新顺序：电脑跑 `nyra phone pair` 出 6 位码（只打印一次；盘上只存
SHA-256 + 过期时间，5 分钟有效、一次用完，文件 0600）→ 用户在手机
Nyra App 里填码确认 → 手机发 `pair.confirm` → 电脑核对通过、状态推到
`paired`、记 `phone_pair_completed` 事件。配对后再开无障碍服务（服务
自己开，或按清单第 6 项手动开）。配对状态机不变（`unpaired →
code-shown → paired → helper-connected → accessibility-on → ready`，
`~/.nyra/phone.json`，重复推同一状态是幂等、非法跳转返回 null）。

### vivo 保活（`src/phoneKeepalive.ts`，只写配置与检测逻辑，不做 root）

针对 vivo V2408A / iQOO 13、Android 15、OriginOS 5，四项：
`background-power`（后台耗电管理允许后台高耗电）、`autostart`（自启动）、
`task-lock`（最近任务锁定）、`no-clean`（i管家别清理），每项附 OriginOS 5
的操作步骤。**只有服务活没活是手机上报的**（`service.status` 心跳，90 秒
内见过算活）；其余三项是用户亲手确认的自认，存在 `phone.json` 的
`keepaliveConfirmed` 里，不冒充成系统检测。`nyra phone keepalive` 核对
一遍并记 `phone_keepalive_checked` 事件。

### 操作循环（`src/phoneHub.ts`，核心侧）

`nyra phone action`（不带 `--confirm` 只演练、打印意向，不动手）：
校验意向 → 守卫（停机/禁碰 App/禁碰键/限流）→ 同 App 串行锁 → 幂等
（同一 `action_id` 只执行一次）→ `type` 带元素目标时先读屏、撞上密码框
就变交接 → `tap` 先读屏验目标（`checkTapTarget`：只有坐标、找不到
对应控件，或目标文字含敏感词，一律拒绝、记 `hands_tap_refused`，第
12 批接上；目标 App 不在前台也拒绝、不瞎点）→ 经中继发 `action.run` →
记活动账本（只记动作/App/结果）+ `phone_action_run` 事件。原文只进
帧，不进账本、事件与日志。

目标文字含敏感词时，先过审批绑定再动手（第 13 批接上）：有绑定且屏幕
没变直接放行；没绑定就问用户（CLI 复用终端审批选择器），批了建绑定、
记 `approval_bound`，复核失败记 `approval_recheck_failed` 并重问；
没批过（没问到、用户拒绝、没接回调）落回验目标拒绝、记
`hands_tap_refused`，不自动放行。绑定只在进程内有效（key 为
`phone_action::<App>::<动作>`），进程结束即失效，不落盘；`type` 的
目标文字含敏感词同样先问，摘要只写字数、不写要输的原文。敏感 tap
没批过时，事件记验目标的理由、返回给调用方的理由用审批门的
（用户拒绝 / 没接回调），多步循环靠它分清“在问人”与技能卡住。

交接 Done 环终于接上了运行时调用方：`PhoneHandoverTracker` 等用户点
Done（`handover.done` 帧写信号文件），点了解记 `handover_done`，10 分钟
没点记 `handover_timeout`——第 8 批里这两个事件只登记、没 emitter 的
缺口，本批补上了。

### 多步任务循环（`src/phoneTaskLoop.ts`，第 14 批）

执行一条已存技能：`nyra phone run-skill <技能id或名字> [--text-1 <值> ...] [--confirm]`
（不带 `--confirm` 只演练：打印步骤清单与参数是否给值，不动手；
参数值不打印）。循环管线：起跑前预检（过期技能、缺参数、`submit` /
技能步存不下参数的动作，一律拒绝、不执行任何步骤）→ 整任务持一把
App 锁（`runPhoneAction` 透传锁持有者，两步之间别的任务插不进来；
步间同步放锁再拿刷新持有时间）→ 逐条执行：每步先等目标出现
（按元素 id 精确找，找不到按标签 + 角色找；上限 10 秒、每 500ms
轮询；匹配到多个取第一个并留记录）→ 调 `runPhoneAction` 过整条
管线（守卫、幂等、审批绑定、验目标）→ 交接（密码框等）等用户点
Done 后重读屏、从下一步续跑，10 分钟没点任务作废。

卡住口径：等目标超时算一次卡住、动作被拒/报错算；问用户（决策器
返回 null、敏感动作没接审批回调）、用户拒绝、交接超时不算。卡住
计数写回磁盘；连续两次卡住技能过期，发 `phone_skill_stale` 并立即
停下。卡住时调中途决策器（先老办法、再 `LocalDecider` 规则替身；
预算每步 2 次、每轮 5 次）：决策成功发 `decider_used`（含老办法
路径，`source` 区分），选中选项同样过守卫/验目标/审批，执行成功
且新办法确实写回后发 `decider_fix_saved`；补救步代替卡住的这一步
继续往下，不追加进技能步骤表。决策器返回 null 就停下、打印卡住的
样子与屏幕选项、非零退出，不猜、不在循环中途弹交互问答。任务级
上限：总时长 10 分钟、执行动作数不超过技能步数 + 决策补救步；
停机开关步间再查一次，停了剩余步骤作废。任务成功清零卡住计数、
`uses` +1 写回。三个事件记进任务自己的运行（与 `phone_action_run`
同一条），只记登记字段。

诚实边界：只在假 bridge 上验过，真机联调没做；`LocalDecider` 按
关键词挑选项，不代表真“看懂”屏幕，Jev live 仍只留接口；
`submit` 步骤 v1 不支持（动作意向没有 submit 字段，
`splitTypeAndSubmit` 仍无循环级调用方）；本批只执行已存技能，
不做“边跑边学”。连续两次卡住就过期可能偏严（手机卡、网慢也会
中招），阈值是既定常数，不擅自改。

### 自检（`src/phoneSelfcheck.ts`）

六项：读屏、点按、输入、滚动、返回键、设置页；只动自己的测试页
（`dev.nyra.mobile`）与系统设置（`com.android.settings`）。核心侧只校验
结果形状：出现这两个包名之外的包就拒收。`nyra phone selfcheck` 跑一遍，
记 `phone_selfcheck_done` 事件（机型、通过几项、总共几项）。

### 运行事件（第 11 批新增 5 个，已登记进 `src/runs.ts` 的 EVENT_FIELDS）

`phone_pair_completed`（设备、机型）、`phone_accessibility_on`（设备）、
`phone_action_run`（动作、App、结果）、`phone_selfcheck_done`（机型、通过
几项、总共几项）、`phone_keepalive_checked`（服务活没活）。只记声明的
字段，不记正文、不记绝对路径、不记密钥类值。

## 已知限制

- 第 11 批写完了手机端（Kotlin 服务 + Capacitor 桥 + hub 客户端 + 配对 +
  保活 + 自检），但 **Kotlin 在这台虚拟机上没编过**（没 JDK / Gradle /
  Android SDK）、**真机联调没做**；`nyra phone screen` 在真机通道接好
  之前一律报未连接。首次真机构建在有 Android SDK 的机器上跑
  `./gradlew assembleDebug`，再在真机上配对、自检、实测银行类 App 冲突。
- 快照里的耗时是事件时间戳相减，是观测值不是精确计时；截图只记指纹。
- 同 App 串行锁本批只有内存版 + 5 分钟过期；跨进程/跨设备的锁等守护
  进程落地后再做。
- 视觉定位接线待接（`describe_image` 已有，但模型暂不能直接看图）；
  M2 的点按目前只能靠元素树，游戏和 WebView 页动不了。
- 运行事件（第 8 批）：锁屏审批卡决定时发 `approval_card_decided`；
  `approval_bound` / `approval_recheck_failed` 在第 13 批已接上
  （操作循环：敏感 tap / type 先问用户，批了建绑定、记
  `approval_bound`，复核失败记 `approval_recheck_failed` 并重问）。
  `handover_done` / `handover_timeout` 在第 11 批已接上
  （`PhoneHandoverTracker`），第 12 批又修了同一个终态会话等第二次
  不再重发。`hands_tap_refused` 在第 12 批已接上（操作循环 tap 前验
  目标）。`phone_skill_stale` / `decider_used` / `decider_fix_saved`
  在第 14 批已接上（多步任务循环：卡住计数跃迁发 stale、决策成功
  发 used、补救成功且新办法写回发 fix_saved）。其余 2 个仍未发出
  （`sentinel_grant_revoked` / `hands_rung_used`，原因见第 8 批文档
  与第 12 批复查：前者须持久化 grant 存储、会改安全语义；后者要的
  阶梯可用性信息循环里没有，先记屏幕档就是造假；第 15 批再复查
  仍无选档调用方，发出条件见 `docs/phone-skills.md` Hands 一节）。
  第 26 批收尾：全部已注册事件逐项核对发出点（第 3 批 20 个中
  18 个已发出、第 4 批 13 个审计账本事件均有真实记录点），仅剩
  上述 2 个未发出，守卫测试 `test-event-registry-guard` 钉死
  例外清单，新登记事件没接发出点会直接红。
