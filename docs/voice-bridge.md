# 语音桥短期凭证（第 5 批，Poki P10）

Poki 的做法：语音桥接是 Mac 上的小工具，只发短期凭证，手机上不存长期
语音 Key。Nyra 照这个思路做：电脑侧签发短期凭证，手机拿凭证到电脑上
换真正的 LiveKit token；provider 的 key 只在电脑上，不出电脑。

## 凭证长什么样

- 一串随机 opaque token（`vb_` + 32 位 hex），不是任何一家 provider 的
  key；丢了也只能按它自己的范围兑一次语音 token。
- 短期：默认 15 分钟，最短 1 分钟，最长 1 小时；过期即废，不续期。
  `--ttl` 超出范围的值夹到边界，不抛错（与 Nyra 其他配置项的容错口径
  一致）。
- 最小权限：范围（scope）只认三样——`voice:stt`（云端转写一次）、
  `voice:livekit:<房间>`（进指定房间）、`voice:call:<房间>`；凭证绑一台
  设备（`deviceId`，字母数字、`-`、`_`，1–64 字），换设备用不了。
- 可吊销：`revoke` 后立刻作废；吊销与签发都记事件。
- 凭证明文只在签发那一刻显示一次；账本（`~/.nyra/voice-bridge.json`，
  0600）里只存 token 的 sha256，不存明文，不进日志与事件。

## 命令

```text
nyra voice bridge mint --device <设备 id> --scope <范围> [--ttl <秒>]
nyra voice bridge list
nyra voice bridge revoke <凭证 id> --yes
```

`list` 只显示 id、状态、设备、范围与过期时间，不显示凭证值与哈希。
`revoke` 是破坏性操作，须加 `--yes`。

## 兑换

手机拿桥凭证到电脑上换真正的 LiveKit token（`exchangeVoiceBridgeCredential`）：

- 兑换时再验一次：按哈希找、没过期、没吊销、设备对得上、范围对得上，
  五项全过才换。范围必须精确相等（`voice:livekit:room-a` 的凭证进不了
  room-b；`voice:stt` 的凭证换不了 LiveKit token）。
- 范围必须是 `voice:livekit:<房间>`；房间从凭证的范围里取，调用方说了
  不算，一房一用。
- 换出来的 LiveKit token 有效期取桥凭证剩余时间与 15 分钟的较小值
  （至少 1 分钟；剩下不到 1 分钟就换不了，重新签一个）。
- LiveKit 服务端凭据（`LIVEKIT_URL` / `LIVEKIT_API_KEY` /
  `LIVEKIT_API_SECRET`）只在电脑上读，没配全时兑换直接失败，不发 token。

## 新运行事件

登记在 `src/runs.ts` 的 `EVENT_FIELDS`：

- `voice_bridge_issued` [credential_id, device_id, scope, ttl_sec]
- `voice_bridge_revoked` [credential_id]

凭证值本身绝不进事件（账本里也只存哈希）。事件目前写
`evidence/voice-bridge/` 下的证据文件（`recordVoiceBridgeEvent`），
不在 RunStore 里——签发/吊销是 CLI 动作，没有运行上下文，与
`dream_run` 的回落口径一致。

## 测试

`tests/node/test-voice-bridge.test.ts`：签发（默认 15 分钟、TTL 夹取）、
范围与设备校验、账本只存哈希、核验五项（有效/设备不对/范围不对/过期/
找不到）、吊销（立刻作废、吊销不存在的返回 false、列表不含凭证值）、
列表状态、兑换（房间从凭证范围里取、有效期取较小值、范围/设备/剩余
时间不对都拒绝、服务端凭据没配全拒绝）。兑换测试用注入的假
`accessTokenFactory`，不联网、不调真 LiveKit。
