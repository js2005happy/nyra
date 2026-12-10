// mobile/android-src/java/dev/nyra/mobile/NyraPhonePlugin.kt
// Capacitor 插件桥（第 11 批）：启动器页（WebView）与原生无障碍服务之间
// 的桥。方法都在后台线程上跑（自检要等好几秒，不能卡主线程）；服务没
// 开就直接报错，不等、不编造。
//
// 插件名 NyraPhone，对应 mobile/src/nyra-phone-plugin.ts 的 TS 定义。
// Capacitor 8 会自动注册带 @CapacitorPlugin 注解的插件，MainActivity
// 里不用再手动加。
package dev.nyra.mobile

import android.content.Intent
import android.os.Build
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

@CapacitorPlugin(name = "NyraPhone")
class NyraPhonePlugin : Plugin() {

    /** 在后台线程上跑，跑完再 resolve/reject（自检、读屏都可能等几秒）。 */
    private fun runAsync(call: PluginCall, block: () -> Unit) {
        Thread {
            try {
                block()
            } catch (e: Exception) {
                call.reject(e.message ?: "插件调用失败")
            }
        }.start()
    }

    private fun serviceOrReject(call: PluginCall): NyraAccessibilityService? {
        val service = NyraPhoneBridge.service()
        if (service == null) {
            call.reject("无障碍服务没开：先在设置里打开 Nyra 的无障碍服务（配对后服务自己开，或按清单手动开）")
        }
        return service
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        val service = NyraPhoneBridge.service()
        val ret = JSObject()
        ret.put("service_on", service != null)
        ret.put("model", Build.MODEL ?: "unknown")
        ret.put("os", "Android ${Build.VERSION.RELEASE ?: "unknown"}")
        call.resolve(ret)
    }

    @PluginMethod
    fun readScreen(call: PluginCall) {
        runAsync(call) {
            val service = serviceOrReject(call) ?: return@runAsync
            val screen = service.readScreen()
            if (screen.has("error")) {
                call.reject(screen.getString("error"))
                return@runAsync
            }
            call.resolve(JSObject.fromJSONObject(screen))
        }
    }

    /**
     * 执行一个动作：call 里传 action（intent + 可选的 text 的 JSON 字符串）。
     * text 只在这一通调用里进服务，用完即丢；插件不记日志。
     */
    @PluginMethod
    fun runAction(call: PluginCall) {
        runAsync(call) {
            val service = serviceOrReject(call) ?: return@runAsync
            val raw = call.getString("action") ?: return@runAsync call.reject("runAction 缺 action")
            val action = JSONObject(raw)
            val result = service.runAction(action)
            call.resolve(JSObject.fromJSONObject(result))
        }
    }

    @PluginMethod
    fun runSelfcheck(call: PluginCall) {
        runAsync(call) {
            val service = serviceOrReject(call) ?: return@runAsync
            val result = service.runSelfcheck()
            call.resolve(JSObject.fromJSONObject(result))
        }
    }

    @PluginMethod
    fun getKeepaliveStatus(call: PluginCall) {
        val service = NyraPhoneBridge.service()
        val ret = JSObject()
        ret.put("service_alive", service != null)
        ret.put("last_event_at", service?.lastEventAt ?: 0)
        call.resolve(ret)
    }

    /** 打开系统无障碍设置页（用户亲手开服务；插件不替用户点开关）。 */
    @PluginMethod
    fun openAccessibilitySettings(call: PluginCall) {
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            .apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
        activity.startActivity(intent)
        call.resolve()
    }
}
