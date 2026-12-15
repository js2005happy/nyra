# LiveKit 语音通话（十年清单第 9 项）

一对一实时语音通话：VAD → STT → LLM → TTS 级联流水线，走 LiveKit Agents
开源栈（Node.js 版），不自研媒体栈。先把“语音通话能打通”做出来，再谈音质。

> 诚实边界：只在临时 home / 假 Room 与 Session / 假插件工厂上验过，
> 外加真 AccessToken 签发与真 Silero VAD 本地加载。真 LiveKit 服务器、
> 真 provider key、真客户端还没跑过（见文末“还没验证什么”）。

插件拼装（`buildLiveKitPlugins`）四环节并行构造（第 23 批：先校验
provider/key 保错误口径，再 VAD/STT/LLM/TTS 并发；旧串行写法等 VAD
模型加载完才 import 其余插件）。真插件包 import 本身在慢机上约
2.7 秒、构造只要几毫秒，这是包体积的构造性成本，测试给显式 30 秒。

## 用法

```bash
# 看状态（开关、服务器、流水线、上限）
nyra voice livekit status

# 开 / 关（默认关，显式 opt-in）
nyra voice livekit enable
nyra voice livekit disable

# 给对方发进房间的 token（6 小时有效，一房一用）
nyra voice livekit token --room nyra-voice-1
nyra voice livekit token --room nyra-voice-1 --identity user

# 开一通（前台跑，挂断后打印总结）
nyra voice livekit call --room nyra-voice-1
nyra voice livekit call --room nyra-voice-1 --peer 小明
```

通话是**直连加入**：`call` 在前台跑到挂断为止，没有常驻 worker、
没有派发队列（那是下一步）。`token` 只给对方进房间用，Nyra 自己用
agent 身份进同一房间。

## 配置

`config.json` 的 `voice.livekit` 一节（非法值回退默认值，不抛错）：

```json
"voice": {
  "livekit": {
    "enabled": false,
    "stt_provider": "openai",
    "stt_language": "zh",
    "tts_provider": "openai",
    "tts_model": "tts-1",
    "tts_voice": "alloy",
    "llm_model": null,
    "max_cost_usd_per_call": 2.0,
    "turn_detection": "auto",
    "endpointing_min_delay_ms": 500,
    "endpointing_max_delay_ms": 3000,
    "max_call_minutes": 120,
    "join_timeout_seconds": 300
  }
}
```

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `false` | 总开关，默认关 |
| `stt_provider` | `openai` | `openai`（OpenAI 兼容接口，默认 whisper-1）或 `deepgram`（默认 nova-3） |
| `stt_language` | `zh` | 转写语言，默认中文 |
| `tts_provider` | `openai` | 本批只接 openai；Cartesia / ElevenLabs 是扩展点 |
| `tts_model` / `tts_voice` | `tts-1` / `alloy` | TTS 模型与音色 |
| `llm_model` | 空 | 空 = 跟随当前 provider 的模型；填了就用填的 |
| `max_cost_usd_per_call` | `2.00` | 每通上限（美元），超了立刻挂断；`0` = 不设上限 |
| `turn_detection` | `auto` | `auto` / `vad` / `stt`；auto 时按 realtime_llm → vad → stt 自动选 |
| `endpointing_min_delay_ms` / `endpointing_max_delay_ms` | `500` / `3000` | 轮次收尾的等待窗口（毫秒） |
| `max_call_minutes` | `120` | 单通最长（分钟），到了挂断 |
| `join_timeout_seconds` | `300` | 等对方进房的超时（秒），没人进就挂断 |

## 凭据（只走环境变量，不进代码、不进文档、不落盘）

| 变量 | 用途 |
|---|---|
| `LIVEKIT_URL` | LiveKit 服务器地址（`wss://...`；配置里的 `url` 优先于它） |
| `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | 签发房间 token 用 |
| `DEEPGRAM_API_KEY` | 只有 `stt_provider` 配了 `deepgram` 时才需要 |

LLM 走 Nyra 当前 provider 的 BYOK（`--provider` 指定哪个就是哪个，
没配 key 就明确报错，不编模型）；ollama 在本机跑不要 key。
STT 用 openai 时走同一个 provider 的 OpenAI 兼容接口（baseUrl + key）。

## 流水线与 provider 切换

`VAD silero → STT → LLM → TTS`：

- **VAD**：Silero，显式加载（失败直接报错，不静默回退到 session 自带的那台）。
- **STT**：`stt_provider` 换一行配置就切（openai ↔ deepgram）。
- **LLM**：跟随当前 provider；`llm_model` 指定模型。
- **TTS**：本批只有 openai；换服务商是下一步的扩展点。

`status` 会打印当前流水线（只报名字与模型，不报 key）。

## 打断与轮次

- 用户在 agent 说话时开口 = 一次打断：记一次数、记一个断点事件，
  TTS 由 session 原生停掉（runner 不再调一次 interrupt）。
- 轮次检测默认 `auto`；endpointing 窗口 500–3000ms 可配。
- 被打断后轮次自然切换，不用重新开一通。

## 成本：可见、可设上限

- 三本账分开算：LLM（token，`config.json` 的定价表）、STT（分钟）、
  TTS（字符）；单价未知时不编数——总花费记“下界 + 未计价”。
- 每通上限默认 **$2.00**，超了先记 `voice_livekit_cost_capped` 事件
  再挂断；`0` = 不设上限；算不出来时不假装触发。
- 挂断后打印总结：时长、轮次、打断次数、STT 秒数、TTS 字数、三本账。
- 通话记录进语音通话账本（`voice-calls.json`，transport `livekit`），
  段落只记元数据与指纹，**不记转写原文**。

## 一对一

- 第二个人进房间立刻挂断（`too_many_participants`）。
- 对方离开即挂断；没人进房 300 秒挂断；单通最长 120 分钟挂断。
- 断线重连靠 LiveKit Room 原生支持（`voice_livekit_reconnected` 事件）；
  群组通话不做。

## 敏感操作先问（Ask 模式）

- 用户说“帮我付钱”“帮我发消息”这类敏感意图时：段落扣下（状态 `held`）、
  agent 先自己打断、再读一句 guardrail 回读——先问，不直接做。
- 通话默认不录音。接通先播一句身份披露：“你好，我是 AI 助手 Nyra。”
  （欧盟 AI 法案第 50 条：对方须被告知自己在跟 AI 说话。）

## 事件

`src/runs.ts` 的 EVENT_FIELDS 已登记（段落复用 `voice_call_transcribed` 等已有事件）：

- `voice_livekit_started`：call_id、room、stt_provider、tts_provider、llm_model
- `voice_livekit_ended`：call_id、duration_seconds、turns、interruptions、cost_usd、end_reason
- `voice_livekit_interrupted`：call_id、text_hash、elapsed_ms
- `voice_livekit_cost_capped`：call_id、cap_usd、spent_usd
- `voice_livekit_reconnected`：call_id、attempt

`end_reason` 取值：`peer_left` / `cost_capped` / `too_many_participants` /
`transport_failed` / `error` / `user_initiated` / `max_duration` /
`no_peer_joined` / `closed`。

## 还没验证什么（真机缺口）

- 真 LiveKit 服务器（自建或 LiveKit Cloud）还没接过；`call` 没在真房间跑过。
- 真 provider key 还没配过（DeepSeek / OpenAI / Deepgram 任一）。
- 真客户端（浏览器 / 手机 LiveKit 客户端进房间）还没试过。
- Cartesia / ElevenLabs TTS、worker 常驻 + 显式派发、群组通话都不在本批。
- 延迟预算（VAD 50ms + STT 150ms + LLM 首 token 400ms + TTS 150ms + 网络 50ms，
  目标 <800ms）还没在真通话里量过。

要验证：配好 `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` 与
各 provider key，`nyra voice livekit enable` 后 `call` 一通、对方用 `token`
进同一房间。

## 相关文档

- 语音指挥（文件转写、回读）：`docs/voice.md`
- 实时语音服务商插件层：`docs/realtime-voice.md`
- 语音通话状态机与账本（loopback / WebRTC）：`docs/voice-call.md`
- AgentCall 对照（会话时序、打断防护、重连形态）：`~/workspace/research_notes/nyra-agentcall-parity-20261203.md`
