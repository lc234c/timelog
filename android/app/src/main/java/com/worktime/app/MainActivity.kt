package com.worktime.app

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeActivity
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStream
import java.io.InputStreamReader
import java.nio.charset.StandardCharsets

class MainActivity : BridgeActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        // 必须在 super.onCreate 之前注册，插件才会进入 Bridge 加载列表
        registerPlugin(WebDavPlugin::class.java)
        registerPlugin(BackupPlugin::class.java)
        registerPlugin(SqlitePlugin::class.java)
        super.onCreate(savedInstanceState)
        // 冷启动时若由「用其他应用打开 .json」唤起，读取并暂存导入内容
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // 应用已在后台时再次「打开」备份文件
        if (handleIntent(intent)) {
            val bridge: Bridge? = bridge
            if (bridge != null) {
                bridge.eval("window.dispatchEvent(new CustomEvent('nativeBackupImport'));", null)
            }
        }
    }

    override fun onBackPressed() {
        // 若 Web 端存在可返回层级（弹窗打开 / 非默认 tab），交由 JS 关闭，不退出应用
        if (BackupPlugin.backEnabled && bridge != null) {
            bridge!!.eval("if(window.__doSystemBack){window.__doSystemBack();}", null)
            return
        }
        super.onBackPressed()
    }

    override fun onResume() {
        super.onResume()
        // 冷启动经「用其他应用打开 .json」进入时，pendingImport 已在 onCreate 暂存，
        // 但 JS 仅在 onNewIntent（应用已在后台）时收到事件；此处补发，确保 Web 就绪后消费导入。
        if (BackupPlugin.pendingImport != null && bridge != null) {
            val h = android.os.Handler(android.os.Looper.getMainLooper())
            // 多次派发，覆盖 Web 尚未就绪的慢启动机型；原生侧不再提前清空，重试安全。
            h.postDelayed(this::dispatchNativeImport, 1000)
            h.postDelayed(this::dispatchNativeImport, 2500)
            h.postDelayed(this::dispatchNativeImport, 4500)
        }
    }

    /** 派发 nativeBackupImport 事件，触发 JS 消费冷启动时暂存的导入内容 */
    private fun dispatchNativeImport() {
        val b: Bridge? = bridge
        if (b != null) {
            b.eval("window.dispatchEvent(new CustomEvent('nativeBackupImport'));", null)
        }
    }

    /**
     * 读取「文件关联」启动传入的 json 内容并暂存。
     * @return 是否成功读到了待导入内容
     */
    private fun handleIntent(intent: Intent?): Boolean {
        if (intent == null) return false
        val action = intent.action
        val uri: Uri = intent.data ?: return false
        if (Intent.ACTION_VIEW == action) {
            try {
                val content = readUri(uri)
                if (content != null && content.isNotEmpty()) {
                    BackupPlugin.pendingImport = content
                    return true
                }
            } catch (e: Exception) {
                // 读取失败则忽略，交由 Web 端提示
            }
        }
        return false
    }

    @Throws(IOException::class)
    private fun readUri(uri: Uri): String? {
        val resolver: ContentResolver = contentResolver
        val sb = StringBuilder()
        resolver.openInputStream(uri).use { `is` ->
            BufferedReader(InputStreamReader(`is`, StandardCharsets.UTF_8)).use { reader ->
                var line: String?
                while ((reader.readLine().also { line = it }) != null) {
                    sb.append(line).append('\n')
                }
            }
        }
        return sb.toString()
    }
}
