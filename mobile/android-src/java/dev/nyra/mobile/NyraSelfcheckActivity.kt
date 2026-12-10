// mobile/android-src/java/dev/nyra/mobile/NyraSelfcheckActivity.kt
// 自检专用测试页（第 11 批）：只有自检用，平时不打开。
// 一个按钮（点按）、一个输入框（打字）、一段可滚的文字（滚动）。
// 控件用 contentDescription 认（nyra-selfcheck-*），不用资源 id，
// 布局全用代码写，不用 XML——自检页长什么样不重要，重要的是每个
// 动作都能在“自己的页”上验一遍，不碰用户的其他 App。
package dev.nyra.mobile

import android.app.Activity
import android.os.Bundle
import android.text.InputType
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

class NyraSelfcheckActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val result = TextView(this).apply {
            contentDescription = "nyra-selfcheck-result"
            text = "还没点"
            textSize = 16f
            setPadding(0, 0, 0, 24)
        }
        val tapButton = Button(this).apply {
            contentDescription = "nyra-selfcheck-tap"
            text = "点我一下"
            setOnClickListener { result.text = "已点" }
        }
        val input = EditText(this).apply {
            contentDescription = "nyra-selfcheck-input"
            hint = "输入框"
            inputType = InputType.TYPE_CLASS_TEXT
        }
        val filler = TextView(this).apply {
            text = (1..40).joinToString("\n") { "自检页第 $it 行（滑得动就行）" }
            textSize = 14f
            setPadding(0, 24, 0, 0)
        }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 48, 48, 48)
            addView(result, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            addView(tapButton, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            addView(input, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            addView(filler, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        setContentView(ScrollView(this).apply { addView(column) })
    }
}
