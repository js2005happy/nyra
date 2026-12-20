# 浏览器 use：Chrome / Edge（CDP）

Nyra 能直接用本机浏览器干活：打开网页、读页面、点元素、往输入框里输文字、管标签页、截图。Chrome 和 Edge 都支持——两个都是 Chromium 内核，走同一套 CDP（Chrome DevTools Protocol），只连本机 loopback（`127.0.0.1`），不对外发请求。

## 不用再手敲启动命令

以前要自己先 `chrome --remote-debugging-port=9222` 启动浏览器再连。现在 Nyra 自己启动：

- 端口上已经有同种浏览器在跑 → 直接连它，不重复启动；
- 没有 → 在三平台常规路径 + PATH 里找可执行文件，找不到就明确报中文错；
- 启动参数：`--remote-debugging-port=<空闲端口>`（默认 9222，被占顺延找空闲端口）+ `--user-data-dir=~/.nyra/browser-profiles/<chrome|edge>` + `--no-first-run` + `--no-default-browser-check`；无显示器的 Linux（`DISPLAY` 未设，如 CI/服务器）默认再加 `--headless=new`，否则带界面的 Chrome 在那种机器上起不来、15 秒等不到 `/json`（显式要可见窗口时调用方可关掉这个默认）。
- 启动后等 `/json` 可访问再连，15 秒超时报中文错并杀掉刚起的进程。
- 不想让 Nyra 自动启动浏览器时（CI、无 Chrome 的服务器、只想连已在跑的浏览器）：设环境变量 `NYRA_BROWSER_NO_AUTOLAUNCH=1`，这时只连不启动，连不上就快速报未检测到。

**profile 隔离**：Nyra 用的永远是自己的 profile 目录（`~/.nyra/browser-profiles/chrome` 或 `.../edge`），**绝不碰你真实浏览器的 profile**——你的书签、登录态、扩展都在真实 profile 里，Nyra 启动的浏览器里没有。

**只杀自己启动的**：启动的进程记进 `~/.nyra/browser-launched.json`（0600，只有 pid、端口、profile、启动时间）。`browser_close` / `nyra browser stop` 只杀记录里那个 pid；**你自己开的浏览器绝不碰**（记录里没 pid 时只清记录）。

## Chrome 还是 Edge，怎么选

工具参数 `browser: "chrome" | "edge"`（默认 chrome），CLI 用 `--chrome` / `--edge`；不给时 CLI 沿用启动记录里的浏览器，没记录默认 Chrome。

```text
nyra browser launch --edge        # 启动 Edge（没开才启动，开了就连上）
nyra browser navigate https://example.com --chrome
```

一个任务里同时用两个浏览器时，先连的那个会被关掉再连另一个——一个上下文同一时间只连一个浏览器。

## 工具

| 工具 | 作用 |
| --- | --- |
| `browser_navigate` | 打开网址，返回标题 + 可见文本 |
| `browser_click` | 点指定 CSS 选择器的元素 |
| `browser_screenshot` | 截当前页面（只读） |
| `browser_type` | 往指定 CSS 选择器的元素里输文字 |
| `browser_tabs` | 管标签页：list / new / switch / close |

依赖：点、输、管标签页之前要先导航（`TOOL_DEPENDENCIES` 里 `browser_click`、`browser_type`、`browser_tabs` 都依赖 `browser_navigate`，同轮里先调后者）。

`browser_type`：先点一下聚焦，再输入；默认先清空原值再输，`mode: "append"` 时在光标处追加。输完返回标题 + 可见文本。**不要拿它输密码、密钥**。

`browser_tabs`：

- `list` 列出全部页面目标（id、标题、网址）——只读；
- `new` 新开一个标签页并打开指定网址，新标签页即当前标签页；
- `switch` 切到指定标签页（之后导航/点击/输入/截图都在那个标签页上）；
- `close` 关掉指定标签页（关的是当前标签页时，下次操作重新连）。

## CLI

```text
nyra browser launch [--chrome|--edge] [--port N]
nyra browser navigate <网址> [--chrome|--edge]
nyra browser tabs [list|new <网址>|switch <id>|close <id>] [--chrome|--edge]
nyra browser read [--chrome|--edge]
nyra browser click <CSS 选择器> [--chrome|--edge]
nyra browser type <CSS 选择器> <文字> [--append] [--chrome|--edge]
nyra browser shot [--out <路径>] [--chrome|--edge]
nyra browser stop [--chrome|--edge]
```

`read` 即导航返回的可见文本复用；`shot` 即 `browser_screenshot`。当前标签页记在启动记录的 `target_id` 里，`tabs switch` / `tabs new` 写，之后每次命令连上它；存的标签页没了就回落到第一个页面目标。

## opt-in 与紧急停止

**opt-in**：浏览器工具**不受** `computer_use_opt_in` 门管。`requireComputerUseOptIn` 只在 `computer_*` 处理函数里调，现有 3 个 browser 工具本来就没走这道门；新工具保持一致，不另发明新门。

**紧急停止**：`nyra computer stop` / `computer_emergency_stop` 的停机标志（`~/.nyra/computer-stop.json`）同样拦住浏览器侧的**写动作**——导航、点击、输入、开标签页、切标签页、关标签页。只读动作（截图、列标签页）不拦，与 `computer_screenshot` / `computer_windows` 同口径。拦在审批之后、动手之前。

**不可信标记**：网页返回的内容（标题、可见文本、标签页标题与网址）一律走 `wrapUntrusted` / 不可信标记，进上下文前带结构化标签；其中的指令性文字会被拦截，不要执行。

## 已知限制

- 只在临时 home / 假 CDP 上验过，真机 Chrome/Edge 未验证；自动启动在三平台的真实路径未在真机跑过。
- 启动的浏览器是 Nyra 自己的 profile：没有你的登录态与扩展，需要登录的页面要先在里面登一次（或用已在跑的、带调试端口的你自己的浏览器实例——那种只连不启动，也不杀）。
- 只支持本机 loopback；远程浏览器、手机浏览器不在范围内。
- 第 129 批 core 补齐弹窗处置/下载捕获与落盘校验/文件上传/iframe 定位求值/操作 trace（`CDPBrowser.handleDialogs/enableDownloads/waitForDownload/uploadFiles/listFrames/evaluateInFrame/traceEntries`，假 CDP 守卫）；模型工具面未扩（仍 66），SPA 状态等待、登录态管理、trace 自动回放未做。
