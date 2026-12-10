// mobile/android-src/java/dev/nyra/mobile/NyraPhoneBridge.kt
// 插件桥与无障碍服务之间的同进程接线（第 11 批）。
//
// 服务起来/掉线时由服务自己调 onServiceConnected / onServiceDisconnected；
// 插件（NyraPhonePlugin）只通过这里拿服务实例，服务没开就直接报错，
// 不偷偷等、不假装连上了。服务状态变化时顺带给启动器页的 hub 客户端
// 发一声（它再决定要不要往中继报 service.status）。
package dev.nyra.mobile

object NyraPhoneBridge {
    /** 服务状态变了（开/关）：启动器页的 hub 客户端用它刷新状态行。 */
    @Volatile
    var onServiceStateChanged: ((serviceOn: Boolean) -> Unit)? = null

    fun service(): NyraAccessibilityService? = NyraAccessibilityService.instance

    fun onServiceConnected() {
        onServiceStateChanged?.invoke(true)
    }

    fun onServiceDisconnected() {
        onServiceStateChanged?.invoke(false)
    }
}
