// mobile/android-src/java/dev/nyra/mobile/MainActivity.kt
// Nyra 手机端主 Activity（第 11 批）：Capacitor 的 BridgeActivity。
// NyraPhonePlugin 带 @CapacitorPlugin 注解，Capacitor 8 会自动注册，
// 这里不用手动加。启动器页（www/index.html）跑在这个 WebView 里。
package dev.nyra.mobile

import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity()
