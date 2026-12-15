package com.worktime.app

import android.app.Activity
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.BufferedReader
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.nio.charset.StandardCharsets

/**
 * 原生备份 / 导入插件
 *
 * 提供三种原生能力，替代 Web PWA 中在安卓 WebView 内不可靠的 <a download> 下载与
 * File System Access API（showSaveFilePicker 在 WebView 中不存在）：
 *
 *  - saveBackup   : 将 JSON 写入「下载」公共目录（MediaStore，API29+）或应用私有下载目录（回退）
 *  - shareBackup  : 通过系统分享面板（ACTION_SEND）分享备份文件
 *  - pickBackup   : 通过原生文档选择器（ACTION_OPEN_DOCUMENT）选择备份文件并读取内容
 *  - consumePendingImport : 返回并清空「用其他应用打开 .json」时暂存的导入内容
 */
@CapacitorPlugin(name = "BackupPlugin")
class BackupPlugin : Plugin() {

    companion object {
        /** 通过文件关联（「用其他应用打开 .json」）冷启动时暂存的导入内容 */
        @JvmField
        var pendingImport: String? = null

        /** 系统返回键是否应交给 Web 端处理（弹窗打开 / 非默认 tab 时为 true） */
        @JvmField
        var backEnabled = false
    }

    // ============================================================
    // 1. 保存到「下载」目录
    // ============================================================
    @PluginMethod
    fun saveBackup(call: PluginCall) {
        val filename = sanitizeName(call.getString("filename", "worktime-backup.json"))
        val content = call.getString("content", "") ?: ""
        val act = activity ?: run {
            call.reject("activity not ready")
            return
        }
        try {
            val uri = writeToDownloads(act, filename, content)
            if (uri == null) {
                call.reject("无法写入下载目录")
                return
            }
            val ret = JSObject()
            ret.put("path", uri.toString())
            ret.put("filename", filename)
            call.resolve(ret)
        } catch (e: Exception) {
            call.reject("保存失败: " + e.message, e)
        }
    }

    // ============================================================
    // 2. 系统分享面板
    // ============================================================
    @PluginMethod
    fun shareBackup(call: PluginCall) {
        val filename = sanitizeName(call.getString("filename", "worktime-backup.json"))
        val content = call.getString("content", "") ?: ""
        val act = activity ?: run {
            call.reject("activity not ready")
            return
        }
        val cacheFile = File(act.cacheDir, filename)
        try {
            FileOutputStream(cacheFile).use { fos ->
                fos.write(content.toByteArray(StandardCharsets.UTF_8))
            }
        } catch (e: IOException) {
            call.reject("生成分享文件失败: " + e.message)
            return
        }
        val uri = FileProvider.getUriForFile(act, act.packageName + ".fileprovider", cacheFile)
        val intent = Intent(Intent.ACTION_SEND)
        intent.type = if (filename.lowercase().endsWith(".csv")) "text/csv" else "application/json"
        intent.putExtra(Intent.EXTRA_STREAM, uri)
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        try {
            act.startActivity(Intent.createChooser(intent, "分享工时记录备份"))
            val ret = JSObject()
            ret.put("shared", true)
            call.resolve(ret)
        } catch (e: android.content.ActivityNotFoundException) {
            call.reject("没有可分享的应用")
        }
    }

    // ============================================================
    // 3. 原生文档选择器（导入）
    // ============================================================
    @PluginMethod
    fun pickBackup(call: PluginCall) {
        val act = activity ?: run {
            call.reject("activity not ready")
            return
        }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
        intent.addCategory(Intent.CATEGORY_OPENABLE)
        // 优先展示 json，但允许任意类型（部分机型 backup 可能是 .txt 或纯文本）
        intent.type = "*/*"
        val mimeTypes = arrayOf("application/json", "application/octet-stream", "text/plain", "text/csv")
        intent.putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes)
        // 使用现代 Capacitor @ActivityCallback 模式：结果回传至 pickBackupResult，
        // 避免已废弃的 startActivityForResult(int)/handleOnActivityResult(int,...) 导致
        // PluginCall 在返回时被释放、call.resolve 永不执行（表现为「文件导入无提醒、无数据」）。
        startActivityForResult(call, intent, "pickBackupResult")
    }

    @ActivityCallback
    fun pickBackupResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        if (result.resultCode == Activity.RESULT_OK && result.data != null && result.data!!.data != null) {
            val uri = result.data!!.data!!
            try {
                val content = readUri(activity, uri)
                val ret = JSObject()
                ret.put("content", content ?: "")
                ret.put("name", queryName(activity, uri))
                call.resolve(ret)
            } catch (e: Exception) {
                call.reject("读取文件失败: " + e.message)
            }
        } else {
            call.reject("cancelled")
        }
    }

    // ============================================================
    // 4. 消费「用其他应用打开」暂存的导入内容
    // ============================================================
    @PluginMethod
    fun consumePendingImport(call: PluginCall) {
        val ret = JSObject()
        ret.put("content", pendingImport ?: "")
        ret.put("available", pendingImport != null)
        // 注意：不在此处清空 pendingImport。交由 Web 端在成功消费后调用 clearPendingImport，
        // 以免 Web 尚未就绪就把导入内容丢弃、且失去重试机会（冷启动较慢的机型尤甚）。
        call.resolve(ret)
    }

    /** Web 端成功消费「用其他应用打开」的导入内容后调用，清空暂存 */
    @PluginMethod
    fun clearPendingImport(call: PluginCall) {
        pendingImport = null
        call.resolve()
    }

    /**
     * Web 端用于告知原生：当前是否存在可返回的层级（弹窗打开 / 非默认 tab）。
     * 为 true 时，系统返回键交由 JS 处理（关闭弹窗 / 切回默认 tab），而非直接退出。
     */
    @PluginMethod
    fun setBackEnabled(call: PluginCall) {
        backEnabled = call.getBoolean("value", false) ?: false
        call.resolve()
    }

    // ============================================================
    // 内部工具
    // ============================================================

    /** 写入下载目录：API29+ 使用 MediaStore，低版本回退到应用私有下载目录 */
    @Throws(IOException::class)
    private fun writeToDownloads(act: Activity, filename: String, content: String): Uri? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues()
            values.put(MediaStore.Downloads.DISPLAY_NAME, filename)
            values.put(
                MediaStore.Downloads.MIME_TYPE,
                if (filename.lowercase().endsWith(".csv")) "text/csv" else "application/json"
            )
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            val coll = MediaStore.Downloads.EXTERNAL_CONTENT_URI
            val uri = act.contentResolver.insert(coll, values) ?: return null
            val os = act.contentResolver.openOutputStream(uri) ?: return null
            os.use { it.write(content.toByteArray(StandardCharsets.UTF_8)) }
            return uri
        }
        // 回退：应用私有外部存储（无需权限），用户可通过文件管理器访问
        val dir = File(act.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "")
        if (dir != null && !dir.exists()) dir.mkdirs()
        val file = File(dir, filename)
        FileOutputStream(file).use { it.write(content.toByteArray(StandardCharsets.UTF_8)) }
        return Uri.fromFile(file)
    }

    @Throws(IOException::class)
    private fun readUri(act: Activity?, uri: Uri): String? {
        val resolver: ContentResolver = act!!.contentResolver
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

    private fun queryName(act: Activity?, uri: Uri): String {
        var result: String? = null
        if (uri.scheme != null && uri.scheme == "content") {
            try {
                act!!.contentResolver.query(uri, null, null, null, null)?.use { cursor: Cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME)
                        if (idx >= 0) result = cursor.getString(idx)
                    }
                }
            } catch (e: Exception) {
                // ignore
            }
        }
        if (result == null) {
            result = uri.path
            val cut = result!!.lastIndexOf('/')
            if (cut != -1) result = result!!.substring(cut + 1)
        }
        return result ?: ""
    }

    private fun sanitizeName(name: String?): String {
        var n = name ?: "worktime-backup.json"
        if (n.trim().isEmpty()) n = "worktime-backup.json"
        n = n.replace(Regex("[\\\\/:*?\"<>|]"), "_").trim()
        // 保留 .json / .csv 扩展名；其余一律补 .json（兼容旧备份文件名）
        val lower = n.lowercase()
        if (!lower.endsWith(".json") && !lower.endsWith(".csv")) n = n + ".json"
        // 防止路径穿越
        val slash = n.lastIndexOf('/')
        if (slash >= 0) n = n.substring(slash + 1)
        return n
    }
}
