// mobile/android-src/java/dev/nyra/mobile/NyraAccessibilityService.kt
// Nyra 手机端无障碍服务（第 11 批）：读屏上控件、找控件、点按/输入/按键、
// 截屏指纹。只借 Mika 的“无障碍服务读屏找按钮”这个思路，不抄 Mika 代码。
//
// 安全边界（与核心侧 src/phoneGuard.ts 同款，手机端再拦一道）：
//   - 禁碰 App（支付、银行、密码管理器）：读屏、动作都拒绝，包名或显示名
//     含下面子串就拦——核心侧也拦，两边都拦才作数；
//   - 撞上支付/登录/验证码页不执行动作，改回 handover（交回用户）；
//   - 密码框不读内容、不代输（setText 之前先看是不是密码框，是就拒绝）；
//   - 不读短信、不读通知、不读剪贴板、不读位置、不录屏、不录音、不 root；
//   - 截图只算 SHA-256 指纹，图本身只在内存里停一下，不写盘、不外发；
//   - 元素文字截到 60 字、最多 150 个元素再发（帧 64 KiB 上限，超了中继拒收）。
//
// 诚实边界：这份代码在本机没编过——VM 上没有 JDK / Android SDK，
// `./gradlew assembleDebug` 须在装了 Android SDK 的机器上跑；真机联调
// 须用户在真机上做，装上之前别说“已在真机上跑通”。
package dev.nyra.mobile

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class NyraAccessibilityService : AccessibilityService() {

    companion object {
        /** 插件桥拿服务实例的唯一入口（同进程单例；服务没开就是 null）。 */
        @Volatile
        var instance: NyraAccessibilityService? = null
            private set

        /** 禁碰 App 子串（与核心侧 DEFAULT_BLOCKED_APPS 同款，大小写不敏感）。 */
        val BLOCKED_APP_SUBSTRINGS = listOf(
            "alipay", "支付宝", "bank", "银行", "wallet", "钱包",
            "1password", "bitwarden", "keepass", "lastpass", "dashlane", "enpass", "密码",
        )

        /** 禁碰页标题子串（与核心侧 DEFAULT_BLOCKED_TITLES 同款）。 */
        val BLOCKED_TITLE_SUBSTRINGS = listOf(
            "锁屏密码", "账号与安全", "account security", "恢复出厂设置", "factory reset",
        )

        /** 发帧前截到的上限（与核心侧 PHONE_SNAPSHOT_MAX_ELEMENTS 一致）。 */
        const val MAX_ELEMENTS = 150

        /** 元素文字截到的上限（与核心侧 PHONE_MAX_TITLE_LEN 一致）。 */
        const val MAX_TEXT_LEN = 60

        fun isBlockedApp(packageName: String, appName: String): Boolean {
            val hay = "$packageName $appName".lowercase()
            return BLOCKED_APP_SUBSTRINGS.any { hay.contains(it.lowercase()) }
        }

        fun isBlockedTitle(title: String): Boolean {
            val hay = title.lowercase()
            return BLOCKED_TITLE_SUBSTRINGS.any { hay.contains(it.lowercase()) }
        }
    }

    /** 最近一次收到无障碍事件的时间（保活心跳用：只记时间，不记内容）。 */
    @Volatile
    var lastEventAt: Long = 0
        private set

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        lastEventAt = System.currentTimeMillis()
        NyraPhoneBridge.onServiceConnected()
    }

    override fun onUnbind(intent: Intent?): Boolean {
        instance = null
        NyraPhoneBridge.onServiceDisconnected()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        instance = null
        NyraPhoneBridge.onServiceDisconnected()
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // 只记“还活着”，不记事件内容、不记屏幕文字。
        lastEventAt = System.currentTimeMillis()
    }

    override fun onInterrupt() {
        // 系统要求实现：手势被打断时不做任何事。
    }

    // ---------------------------------------------------------------- 读屏

    /** 当前屏快照（PhoneScreenSnapshot 的 JSON 形态，schema_version 1）。 */
    fun readScreen(): JSONObject {
        val root = rootInActiveWindow
            ?: return JSONObject().put("error", "当前没有活动窗口（可能在锁屏或刚切 App，等一下再试）")
        val pkg = root.packageName?.toString() ?: ""
        val appName = appLabel(pkg)
        if (isBlockedApp(pkg, appName)) {
            return JSONObject().put("error", "App“$appName”在禁碰名单里，不读屏")
        }
        val out = JSONObject()
        out.put("schema_version", 1)
        out.put("app", JSONObject().put("package", pkg).put("name", appName))
        out.put("display", "main")
        val metrics = resources.displayMetrics
        out.put("screenWidth", metrics.widthPixels)
        out.put("screenHeight", metrics.heightPixels)
        val elements = JSONArray()
        collectElements(root, elements, metrics.widthPixels, metrics.heightPixels)
        out.put("elements", elements)
        out.put("screenshotSha256", screenshotSha256())
        out.put("at", java.time.Instant.now().toString())
        return out
    }

    private fun appLabel(pkg: String): String {
        return try {
            val info = packageManager.getApplicationInfo(pkg, 0)
            packageManager.getApplicationLabel(info).toString()
        } catch (_: Exception) {
            pkg
        }
    }

    /** 递归收元素：有文字或可点的才要；密码框只报“有个密码框”，不读内容。 */
    private fun collectElements(node: AccessibilityNodeInfo, out: JSONArray, w: Int, h: Int) {
        if (out.length() >= MAX_ELEMENTS) return
        val text = node.text?.toString() ?: ""
        val desc = node.contentDescription?.toString() ?: ""
        val shown = text.ifEmpty { desc }
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        val inScreen = bounds.left >= 0 && bounds.top >= 0 && bounds.right > bounds.left &&
            bounds.bottom > bounds.top && bounds.right <= w && bounds.bottom <= h
        if (inScreen && (shown.isNotEmpty() || node.isClickable)) {
            val kind = when {
                node.isPassword -> "password"
                node.isEditable -> "input"
                node.isClickable && (node.className?.toString()?.contains("Button") == true) -> "button"
                node.className?.toString()?.contains("Image") == true -> "image"
                else -> "text"
            }
            val el = JSONObject()
            // id 由类名 + 坐标定：同一屏上同一个位置就是同一个控件，两次读屏能对上。
            el.put("id", "${node.className}@${bounds.left},${bounds.top}")
            el.put("text", if (node.isPassword) "[密码框]" else shown.take(MAX_TEXT_LEN))
            el.put("bounds", JSONObject()
                .put("left", bounds.left).put("top", bounds.top)
                .put("right", bounds.right).put("bottom", bounds.bottom))
            el.put("clickable", node.isClickable)
            el.put("kind", kind)
            out.put(el)
        }
        for (i in 0 until node.childCount) {
            node.getChild(i)?.let { collectElements(it, out, w, h) }
        }
    }

    /**
     * 截屏指纹（API 30+ 才有 takeScreenshot）：图只在内存里算一次 hash，
     * 不写盘、不外发；API 不够或截不到就返回 null（快照里照样是合法值）。
     */
    private fun screenshotSha256(): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        val latch = CountDownLatch(1)
        var hash: String? = null
        takeScreenshot(
            Display.DEFAULT_DISPLAY,
            mainExecutor,
            object : TakeScreenshotCallback {
                override fun onSuccess(screenshot: AccessibilityService.ScreenshotResult) {
                    try {
                        val buffer = screenshot.hardwareBuffer
                        val bitmap = android.graphics.Bitmap.wrapHardwareBuffer(buffer, screenshot.colorSpace)
                        if (bitmap != null) {
                            val stream = ByteArrayOutputStream()
                            bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)
                            val digest = MessageDigest.getInstance("SHA-256").digest(stream.toByteArray())
                            hash = digest.joinToString("") { "%02x".format(it) }
                            bitmap.recycle()
                        }
                        buffer.close()
                    } catch (_: Exception) {
                        hash = null
                    } finally {
                        latch.countDown()
                    }
                }

                override fun onFailure(errorCode: Int) {
                    latch.countDown()
                }
            },
        )
        latch.await(2, TimeUnit.SECONDS)
        return hash
    }

    // ---------------------------------------------------------------- 动作

    /**
     * 执行一个动作意向（核心侧发来的 action.run 信封里的 intent + text）。
     * 返回 { ok, summary }，撞上只该用户做的页时回 { ok:false, handover }。
     * text 只在这一通调用里用，用完就丢，不记日志、不写盘。
     */
    fun runAction(actionJson: JSONObject): JSONObject {
        val kind = actionJson.optString("kind", "")
        val app = actionJson.optString("app", "")
        val root = rootInActiveWindow
            ?: return errResult("当前没有活动窗口，动作没做")
        val pkg = root.packageName?.toString() ?: ""
        val appName = appLabel(pkg)
        if (isBlockedApp(pkg, appName)) {
            return errResult("App“$appName”在禁碰名单里，不动手")
        }
        if (pkg != app && kind != "open-app") {
            return errResult("目标 App $app 不在前台（当前是 $pkg），不瞎做")
        }
        // 撞上支付/登录/验证码页：不执行，改回交接（核心侧 detectHandover 同款判断）。
        if (kind != "screenshot") {
            val handover = detectHandover(root)
            if (handover != null) {
                return JSONObject()
                    .put("ok", false)
                    .put("summary", "撞上只该用户做的页，没动手")
                    .put("handover", handover)
            }
        }
        return when (kind) {
            "tap" -> doTap(actionJson, root)
            "swipe" -> doSwipe(actionJson)
            "type" -> doType(actionJson, root)
            "key" -> doKey(actionJson)
            "open-app" -> doOpenApp(app)
            "screenshot" -> JSONObject().put("ok", true)
                .put("summary", "截屏指纹已算（只记 hash，不存图）")
            else -> errResult("未知的动作种类：$kind")
        }
    }

    private fun errResult(summary: String): JSONObject =
        JSONObject().put("ok", false).put("summary", summary)

    /** 当前屏文字里找支付/登录/验证码的词（与核心侧 detectHandover 同款）。 */
    private fun detectHandover(root: AccessibilityNodeInfo): JSONObject? {
        val texts = StringBuilder()
        collectTexts(root, texts)
        val all = texts.toString()
        val reason = when {
            Regex("支付|付款|转账|\\bpay\\b|payment", RegexOption.IGNORE_CASE).containsMatchIn(all) -> "payment"
            Regex("验证码|verification\\s*code|\\botp\\b", RegexOption.IGNORE_CASE).containsMatchIn(all) -> "verification-code"
            root.findPasswordNode() != null ||
                Regex("登录|登陆|sign\\s*in|log\\s*in", RegexOption.IGNORE_CASE).containsMatchIn(all) -> "login"
            else -> null
        } ?: return null
        val detail = when (reason) {
            "payment" -> "当前页在付钱：请用户自己在主屏幕上完成支付，Nyra 不碰支付。"
            "verification-code" -> "当前页要填验证码：请用户自己填，Nyra 不读、不代填验证码。"
            else -> "当前页要登录：请用户自己登录，Nyra 不碰账号密码。"
        }
        return JSONObject()
            .put("reason", reason)
            .put("app", root.packageName?.toString() ?: "")
            .put("detail", detail)
            .put("resumeCheckpoint", "screen:${root.packageName}")
    }

    private fun collectTexts(node: AccessibilityNodeInfo, out: StringBuilder) {
        node.text?.let { if (it.isNotEmpty()) out.append(it).append('\n') }
        for (i in 0 until node.childCount) {
            node.getChild(i)?.let { collectTexts(it, out) }
        }
    }

    private fun AccessibilityNodeInfo.findPasswordNode(): AccessibilityNodeInfo? {
        if (isPassword) return this
        for (i in 0 until childCount) {
            getChild(i)?.findPasswordNode()?.let { return it }
        }
        return null
    }

    private fun findNodeById(root: AccessibilityNodeInfo, id: String): AccessibilityNodeInfo? {
        val bounds = Rect()
        root.getBoundsInScreen(bounds)
        if ("${root.className}@${bounds.left},${bounds.top}" == id) return root
        for (i in 0 until root.childCount) {
            root.getChild(i)?.let { findNodeById(it, id)?.let { found -> return found } }
        }
        return null
    }

    private fun doTap(actionJson: JSONObject, root: AccessibilityNodeInfo): JSONObject {
        val target = actionJson.optJSONObject("target") ?: return errResult("tap 没给 target")
        val x: Float
        val y: Float
        if (target.has("element_id")) {
            val node = findNodeById(root, target.getString("element_id"))
                ?: return errResult("快照里的元素找不到了（页面可能变了），没点")
            if (!node.isClickable) return errResult("这个元素点不了")
            val b = Rect()
            node.getBoundsInScreen(b)
            x = (b.left + b.right) / 2f
            y = (b.top + b.bottom) / 2f
        } else {
            x = target.optDouble("x", -1.0).toFloat()
            y = target.optDouble("y", -1.0).toFloat()
            if (x < 0 || y < 0) return errResult("tap 坐标不对")
        }
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0, 100)
        val ok = dispatchGestureSync(GestureDescription.Builder().addStroke(stroke).build())
        return if (ok) JSONObject().put("ok", true).put("summary", "已点（$x,$y）")
        else errResult("点按没发出去（手势被系统拦了）")
    }

    private fun doSwipe(actionJson: JSONObject): JSONObject {
        val direction = actionJson.optString("direction", "")
        val metrics = resources.displayMetrics
        val cx = metrics.widthPixels / 2f
        val cy = metrics.heightPixels / 2f
        val span = (metrics.heightPixels * 0.4).toFloat()
        val (sx, sy, ex, ey) = when (direction) {
            "up" -> arrayOf(cx, cy + span / 2, cx, cy - span / 2)
            "down" -> arrayOf(cx, cy - span / 2, cx, cy + span / 2)
            "left" -> arrayOf(cx + span / 2, cy, cx - span / 2, cy)
            "right" -> arrayOf(cx - span / 2, cy, cx + span / 2, cy)
            else -> return errResult("滑动方向不对：$direction")
        }
        val path = Path().apply { moveTo(sx, sy); lineTo(ex, ey) }
        val stroke = GestureDescription.StrokeDescription(path, 0, 500)
        val ok = dispatchGestureSync(GestureDescription.Builder().addStroke(stroke).build())
        return if (ok) JSONObject().put("ok", true).put("summary", "已滑 $direction")
        else errResult("滑动没发出去（手势被系统拦了）")
    }

    private fun doType(actionJson: JSONObject, root: AccessibilityNodeInfo): JSONObject {
        val target = actionJson.optJSONObject("target") ?: return errResult("type 没给 target")
        if (!target.has("element_id")) return errResult("type 须指明元素（不往凭空坐标里输字）")
        val node = findNodeById(root, target.getString("element_id"))
            ?: return errResult("快照里的输入框找不到了，没输")
        if (node.isPassword) {
            return JSONObject()
                .put("ok", false)
                .put("summary", "目标是密码框，没输")
                .put("handover", JSONObject()
                    .put("reason", "login")
                    .put("app", root.packageName?.toString() ?: "")
                    .put("detail", "要输的地方是密码框：请用户自己输，Nyra 不碰密码。")
                    .put("resumeCheckpoint", "action:${actionJson.optString("action_id", "")}"))
        }
        if (!node.isEditable) return errResult("这个元素输不进字")
        // text 只在这一通调用里用：核心侧发来的原文，用完即丢，不记日志。
        val text = actionJson.optString("text", "")
        val args = Bundle().apply {
            putCharSequence(
                AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text,
            )
        }
        val ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        return if (ok) JSONObject().put("ok", true).put("summary", "已输入 ${text.length} 字")
        else errResult("输字没成功")
    }

    private fun doKey(actionJson: JSONObject): JSONObject {
        // 电源键不在可按之列（无障碍服务本来也按不了电源键；核心侧禁按名单同款）。
        val action = when (actionJson.optString("key", "")) {
            "back" -> GLOBAL_ACTION_BACK
            "home" -> GLOBAL_ACTION_HOME
            "recent" -> GLOBAL_ACTION_RECENTS
            "volume-up" -> return errResult("音量键不走无障碍全局动作，改走系统按键（本批不做）")
            "volume-down" -> return errResult("音量键不走无障碍全局动作，改走系统按键（本批不做）")
            else -> return errResult("未知的按键：${actionJson.optString("key", "")}")
        }
        val ok = performGlobalAction(action)
        return if (ok) JSONObject().put("ok", true).put("summary", "已按 ${actionJson.optString("key", "")}")
        else errResult("按键没发出去")
    }

    private fun doOpenApp(pkg: String): JSONObject {
        if (isBlockedApp(pkg, pkg)) return errResult("App $pkg 在禁碰名单里，不打开")
        val intent = packageManager.getLaunchIntentForPackage(pkg)
            ?: return errResult("打不开 App $pkg（没找到启动入口）")
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            startActivity(intent)
            JSONObject().put("ok", true).put("summary", "已打开 $pkg")
        } catch (_: Exception) {
            errResult("打开 $pkg 失败")
        }
    }

    private fun dispatchGestureSync(gesture: GestureDescription): Boolean {
        val latch = CountDownLatch(1)
        var ok = false
        dispatchGesture(gesture, object : GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription) {
                ok = true
                latch.countDown()
            }

            override fun onCancelled(gestureDescription: GestureDescription) {
                latch.countDown()
            }
        }, null)
        latch.await(5, TimeUnit.SECONDS)
        return ok
    }

    // ---------------------------------------------------------------- 自检

    /**
     * 兼容性自检（Mika P9 的 Nyra 版）：只动自己的测试页（NyraSelfcheckActivity）
     * 和系统设置页，试读屏、点按、打字、滚动、返回；不碰用户的其他 App，
     * 不改设置，不联网。报告只含机型、系统版本和每项结果。
     */
    fun runSelfcheck(): JSONObject {
        val items = JSONArray()
        // 1. 读屏：在自己的测试页上读元素树。
        launchSelfcheckActivity()
        Thread.sleep(1200)
        var root = rootInActiveWindow
        var ok = root != null && root.packageName?.toString() == packageName
        items.put(item("read-screen", ok, if (ok) "读出自己测试页的元素树" else "测试页没起来，读不到元素树"))
        // 2. 点按：点测试页上的“点我一下”按钮，看结果文案变没变。
        val tapBefore = findByDescription(root, "nyra-selfcheck-tap")
        var tapped = false
        if (tapBefore != null) {
            val b = Rect()
            tapBefore.getBoundsInScreen(b)
            val path = Path().apply { moveTo((b.left + b.right) / 2f, (b.top + b.bottom) / 2f) }
            tapped = dispatchGestureSync(
                GestureDescription.Builder()
                    .addStroke(GestureDescription.StrokeDescription(path, 0, 100)).build(),
            )
            Thread.sleep(600)
        }
        root = rootInActiveWindow
        val resultNode = root?.let { findByDescription(it, "nyra-selfcheck-result") }
        val tapOk = tapped && resultNode?.text?.toString() == "已点"
        items.put(item("tap", tapOk, if (tapOk) "点了测试按钮，结果文案变了" else "点按没反应"))
        // 3. 打字：在测试页输入框里输 "test"，读回来对一下。
        val input = root?.let { findByDescription(it, "nyra-selfcheck-input") }
        var typeOk = false
        if (input != null && input.isEditable && !input.isPassword) {
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "test")
            }
            if (input.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                Thread.sleep(400)
                val back = rootInActiveWindow?.let { findByDescription(it, "nyra-selfcheck-input") }
                typeOk = back?.text?.toString() == "test"
            }
        }
        items.put(item("type", typeOk, if (typeOk) "输入框里输了 test，读回来一致" else "打字没成功"))
        // 4. 滚动：在测试页上滑，看元素树变没变。
        val before = snapshotText(rootInActiveWindow)
        val metrics = resources.displayMetrics
        val cx = metrics.widthPixels / 2f
        val cy = metrics.heightPixels / 2f
        val span = (metrics.heightPixels * 0.4).toFloat()
        val path = Path().apply { moveTo(cx, cy + span / 2); lineTo(cx, cy - span / 2) }
        dispatchGestureSync(
            GestureDescription.Builder()
                .addStroke(GestureDescription.StrokeDescription(path, 0, 500)).build(),
        )
        Thread.sleep(600)
        val after = snapshotText(rootInActiveWindow)
        val scrollOk = before != after
        items.put(item("scroll", scrollOk, if (scrollOk) "滑了一下，页面内容变了" else "滑了但页面没动（可能页太短滑不动）"))
        // 5. 返回键：回上一页，测试页应该关掉。
        performGlobalAction(GLOBAL_ACTION_BACK)
        Thread.sleep(800)
        val backRoot = rootInActiveWindow
        val backOk = backRoot == null || backRoot.className?.toString()?.contains("NyraSelfcheckActivity") != true
        items.put(item("back-key", backOk, if (backOk) "按了返回，测试页关了" else "按了返回，测试页还在"))
        // 6. 系统设置页：打开设置、读元素、再回来。
        val settingsIntent = Intent(Settings.ACTION_SETTINGS).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
        var settingsOk = false
        try {
            startActivity(settingsIntent)
            Thread.sleep(1500)
            val sRoot = rootInActiveWindow
            settingsOk = sRoot != null && sRoot.packageName?.toString() == "com.android.settings" &&
                (sRoot.childCount > 0)
            performGlobalAction(GLOBAL_ACTION_BACK)
        } catch (_: Exception) {
            settingsOk = false
        }
        items.put(
            item("settings-page", settingsOk, if (settingsOk) "打开了系统设置页并读出元素" else "系统设置页没打开或读不到元素"),
        )
        val passed = (0 until items.length()).count { items.getJSONObject(it).getBoolean("ok") }
        return JSONObject()
            .put("model", Build.MODEL ?: "unknown")
            .put("os", "Android ${Build.VERSION.RELEASE ?: "unknown"}")
            .put("passed", passed)
            .put("total", items.length())
            .put("items", items)
    }

    private fun item(id: String, ok: Boolean, detail: String): JSONObject =
        JSONObject().put("id", id).put("ok", ok).put("detail", detail)
            .put("app", if (id == "settings-page") "com.android.settings" else packageName)

    private fun launchSelfcheckActivity() {
        val intent = Intent(this, NyraSelfcheckActivity::class.java)
            .apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
        startActivity(intent)
    }

    private fun findByDescription(root: AccessibilityNodeInfo?, desc: String): AccessibilityNodeInfo? {
        if (root == null) return null
        if (root.contentDescription?.toString() == desc) return root
        for (i in 0 until root.childCount) {
            root.getChild(i)?.let { findByDescription(it, desc)?.let { found -> return found } }
        }
        return null
    }

    private fun snapshotText(root: AccessibilityNodeInfo?): String {
        if (root == null) return ""
        val sb = StringBuilder()
        collectTexts(root, sb)
        return sb.toString()
    }
}
