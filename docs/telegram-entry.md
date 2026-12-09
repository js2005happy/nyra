# Telegram 入口（第 5 批，nanoMuse N11）

Telegram 是 Nyra 的第一个真接通的聊天入口：测试 bot @crazy_nyra_bot
已建好并验通过。这一节写配对、allowlist、每 chat 独立会话、chat 内
审批卡片与 Deliver here。适配器本身是 Phase 1 的骨架
（`src/bot/channels/telegram.ts`，长轮询收消息、发/编辑文本、回按钮
回调、下载文件），第 5 批没重写它，只补了入口的门与接线。

## Token 从哪来（四来源）

`resolveTelegramTokenAsync` 按这个顺序找（`src/bot/telegramToken.ts`）：

1. config 里 `bot.telegram.token_source` 是 `"connector"` 时，走连接器
   交换：Nyra 运行时向 authd 要一个 surrogate（`hsurr:` 占位符）放进
   URL 路径，出口代理把它换成真 token。真 token 只存在 Muse 的连接器
   库（`custom.telegram`）里，不可读出原文；Nyra 绝不把 token 值写进
   文件、环境变量、日志或聊天，只在内存里用。
2. 否则走原来的三来源：环境变量 `TELEGRAM_BOT_TOKEN` → 密码箱同名条目
   → 同名文件。

连接器这条路只在有 authd 的环境里能走（Muse 运行时）；用户自己的机器
上没有 authd，走原来的三来源——token 由用户在 @BotFather 拿到后按
`docs/channels.md` §5.4 存进去。

**关键坑（2026-12-09 实测）**：surrogate 必须不经 percent-encoding
直接放进 URL 路径（`:` 不编码），否则代理认不出、Telegram 回 404。
`TelegramAdapter` 的 `url()` 是模板拼接、不编码，正好符合；不要对它
再包一层 encode。`nyra bot telegram status` 与 `nyra channels health`
只显示“已配置（连接器，启动时交换）”，不回显任何凭证值；
`nyra channels health` 在连接器来源时做一次 live `getMe`（只读）来
验 token/adapter 两项。

**已知局限**：daemon/worker 的 notifier 是同步建的，用不了连接器来源，
仍须环境变量/密码箱/文件里的 token；见 `docs/telegram-entry.md` 末尾
与 `docs/channels.md` §5.4。

## 配对码绑定（只认绑定的 chat）

- 电脑上跑 `nyra bot telegram pair`，生成一个 6 位配对码（去掉了容易
  看错的 0/O/1/I/L），10 分钟有效、一次性；同一时间只有一个有效的码，
  发新码就作废旧码。码只在生成它的终端上显示一次，不记进任何事件
  （`telegram_pair_code_issued` 事件只记有效秒数）。
- 用户在 Telegram 私聊里把码发给 Bot 即完成绑定。第一个绑定的 chat 在
  没配 `bot.owner` 且账本里还没有 owner 时成为 owner，之后绑定的是
  member。
- 账本是 `~/.nyra/telegram-allowlist.json`（0600，原子写），只记 chat
  id、角色、来源与时间，不记用户原文与 token。
- CLI 也能直接放行：`nyra bot telegram allow <chatId> [owner|admin|member]`
  （例如群聊）；`nyra bot telegram allowlist` 列出已绑定的 chat；
  `nyra bot telegram unbind <chatId>` 解绑。

## 门：谁能用

- 这道门只在直接跑 `nyra bot telegram start` 时拦（`bindingId === null`）。
  网关（`nyra channels start`）下不拦，绑定的准入规则说了算。实现上门是
  显式开关（`BotRunnerOptions.telegramPairingGate`，只在直接启动时传
  `true`，默认不开），不是按 `bindingId` 推断——这样网关按绑定建的 runner
  与测试直接构造的 runner 不会被误拦。
- config 里已配的 owner/admins/members 本来就认，不用先配对。
- 没绑定的 chat 发来的消息不进模型：私聊回一句配对提示（每小时最多
  一次），群聊静默丢弃。
- 角色是动态层，不改 config：每次消息都现查账本，配对完立刻生效，不用
  重启。`telegramRoleFor` 的顺序是 config 的 owner/admins/members（按
  发信人 id）优先，再看账本里这个 chat 绑的角色，都没有是 guest。
- 审批白名单（`telegramCanApprove`）同样现查：config 的 owner/admins，
  或私聊里绑了 owner/admin 角色的 chat。群聊不认账本角色——群被放行不
  等于群里任何人都能批，群里批只能走 config 的 owner/admins。

## 每 chat 独立会话

会话 key 沿用 Phase 1 的口径：私聊按 `telegram:<senderId>`，群聊按
`telegram:<chatId>:<threadId>`。会话历史与长期记忆按这个 key 隔离；
不同 chat 的消息不会串到同一个会话里。`sessionKeyFor` 的覆盖在
`tests/node/test-bot-core.test.ts`。

## Chat 内审批卡片

审批照常走 `approvalBridge`：需要批的动作先在发起的 chat 里发一张卡片
（行内按钮“批准/拒绝”，或回 `/approve <id>` / `/reject <id>`），批了
才跑，批的人与方式记进审计与运行事件。Deliver here 设了时，卡片改发
到 Deliver here 的 chat（见下节）。

**真闭环待用户配合**：getMe 与长轮询已用真 token 跑通（见下节），但
“用户发消息 → Bot 回复 → 点一次通过、一次拒绝”这条完整链路须用户在
Telegram 里给 @crazy_nyra_bot 发消息时才能跑——虚拟机这边看不到用户
的消息，也发不出用户那一侧的点击。

## Deliver here

- 用户在某个 chat 里发 `/deliver-here`（只机主/管理员），那个 chat 就
  成为投递目标；再发 `/deliver-here off` 取消。
- 生效范围：notifier 的主动推送（任务结果、Heartbeat、watch）与审批
  卡片。没设时各走各的默认目标：notifier 走 config 的
  `target_chat_id`，审批卡走发起的会话。
- 存储是 `~/.nyra/bot-delivery.json`（0600），只记 chat id、渠道与
  时间，不记消息内容。设/清都记一条 `bot_deliver_here_set` /
  `bot_deliver_here_cleared` 事件。
- 注意：Deliver here 只改“推到哪”，不负责“开不开”——notifier 仍须
  config 里显式开 + 配了 owner + 有目标会话，缺一个就不推。

## 新运行事件

登记在 `src/runs.ts` 的 `EVENT_FIELDS`（第 5 批 8 个里的 5 个是入口的）：

- `telegram_pair_code_issued` [expires_in_sec]——只记有效秒数，不记码
- `telegram_paired` [chat_id, role]
- `telegram_unbound` [chat_id]
- `bot_deliver_here_set` [chat_id, channel]
- `bot_deliver_here_cleared` [channel]

## 真接口验证状态（2026-12-09）

- 已验通：`getMe`（bot id 9246772896，@crazy_nyra_bot）、30 秒长轮询
  `pollOnce`（0 条更新——当时用户还没给 bot 发消息）。surrogate 不经
  编码放进 URL 路径的写法已在真接口上验过。
- 未验：完整消息循环（用户发消息 → Bot 回复）与 chat 内审批各一次
  （通过、拒绝）。这两项须用户在 Telegram 里发消息时才能跑，见上节。
- 测试：`tests/node/test-telegram-connector-token.test.ts`（假 authd
  unix socket + 假 fetch，不联网、不用真 token）、
  `tests/node/test-telegram-pairing.test.ts`（配对码格式/过期/一次性、
  门、动态角色、审批白名单、解绑）、
  `tests/node/test-telegram-delivery.test.ts`（设/读/清、损坏回落、
  notifier 目标改向、`/deliver-here` 命令与角色门）。

## 已知局限

- daemon/worker 的 notifier 是同步建的（`buildNotifierFromConfig` 不走
  异步解析），连接器来源的 token 它拿不到；daemon 推送要用 Telegram
  时，token 仍须走环境变量/密码箱/文件。`nyra bot telegram start` 与
  渠道网关走异步解析，不受这个限制。
- 配对码与 allowlist 只管 Telegram 直接启动；网关下的准入走绑定规则。
- 审批卡片的按钮回调依赖 Telegram 回调机制；群聊里批只能走 config 的
  owner/admins（见“审批白名单”）。
