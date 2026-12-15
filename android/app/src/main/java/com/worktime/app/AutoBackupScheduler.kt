package com.worktime.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.util.Log
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets

/**
 * 后台定时上传的调度器（单位：天）
 *
 * 为什么需要它：
 *  JS 侧的 setInterval 在 App 进入后台后会被 Android 冻结（WebView 的 JS 引擎
 *  会被挂起以省电），所以「前台阈值检查 + 后台闹钟」必须分两套机制。
 *  AlarmManager 是系统级闹钟，不依赖进程存活，国产 ROM 也不会随意清除。
 *
 * 为什么用 inexact 而非 exact：
 *  setExactAndAllowWhileIdle 需要 SCHEDULE_EXACT_ALARM 权限（Android 12+ 默认不授予，
 *  要引导用户去设置页手动开），而 inexact 无需任何权限，且系统会把多次唤醒攒批 ——
 *  对「每天备份一次」这种场景，差几分钟完全无所谓。
 *
 * 为什么配置存SharedPreferences 而不是读文件：
 *  Receiver 在应用进程被杀后也会被拉起，此时 WebView 不存在、localStorage 不可靠，
 *  只有原生侧存储是稳定的。
 *
 * 注意：本对象被 Java 侧的 WebDavPlugin 以「类名.方法/常量」直接调用，
 * 故公共成员加 @JvmStatic，确保 Java 可见（object + @JvmStatic val 在命名类上生成公开静态字段）。
 */
object AutoBackupScheduler {

    private const val TAG = "AutoBackup"

    /** 调度相关键 */
    private const val PREF = "autobackup"
    const val KEY_ENABLED = "enabled"
    const val KEY_DAYS = "days"
    /** 上次「后台闹钟」上传成功的时间戳（毫秒） */
    const val KEY_LAST_NATIVE = "lastNativeAt"
    /** 上次后台闹钟的执行结果描述，仅供 UI 展示排查 */
    const val KEY_LAST_MSG = "lastMsg"

    /** 默认间隔：1 天 */
    const val DEFAULT_DAYS = 1
    /** 允许的最小间隔：1 天。再小就失去「每天备份」的意义，且徒增耗电与流量。 */
    const val MIN_DAYS = 1
    /** 允许的最大间隔：30 天 */
    const val MAX_DAYS = 30
    /** AlarmManager 的 requestCode，固定即可（覆盖式注册） */
    private const val REQUEST_CODE = 0x5741

    /** 间隔天数换算成毫秒 */
    const val DAY_MS = 24L * 60 * 60 * 1000L

    // ============================================================
    // 配置读写
    // ============================================================
    @JvmStatic
    fun prefs(ctx: Context): SharedPreferences =
        ctx.applicationContext.getSharedPreferences(PREF, Context.MODE_PRIVATE)

    /**
     * 归一化天数：非法值一律回落到默认，避免 UI 传进来一个 0 或负数
     * 把AlarmManager 设成高频狂响。
     */
    @JvmStatic
    fun normalizeDays(days: Int): Int {
        if (days < MIN_DAYS) return DEFAULT_DAYS
        if (days > MAX_DAYS) return MAX_DAYS
        return days
    }

    @JvmStatic
    fun getDays(ctx: Context): Int = normalizeDays(prefs(ctx).getInt(KEY_DAYS, DEFAULT_DAYS))

    @JvmStatic
    fun isEnabled(ctx: Context): Boolean = prefs(ctx).getBoolean(KEY_ENABLED, false)

    // ============================================================
    // 注册 / 取消
    // ============================================================

    /**
     * 按「每 N 天」重新注册闹钟。
     *
     * 注意 setInexactRepeating 的语义：以传入的触发时间点为起点周期重复。
     * 这里用 System.currentTimeMillis() + 间隔，保证「改完设置后 N 天内必传一次」，
     * 而不是等到下一个自然周期对齐点。
     *
     * @param days 间隔天数，非法值会被 normalizeDays 纠正
     * @return 实际生效的间隔天数
     */
    @JvmStatic
    fun schedule(ctx: Context, days: Int): Int {
        val d = normalizeDays(days)
        prefs(ctx).edit().putInt(KEY_DAYS, d).putBoolean(KEY_ENABLED, true).apply()
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        if (am == null) {
            // 极端情况下系统服务不可用，退化为「仅前台阈值检查」，不崩
            Log.w(TAG, "AlarmManager unavailable, fallback to foreground-only")
            return d
        }
        val pi = pendingIntent(ctx)
        val interval = d * DAY_MS
        val triggerAt = System.currentTimeMillis() + interval
        am.cancel(pi)
        am.setInexactRepeating(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, interval, pi)
        Log.i(TAG, "scheduled every " + d + " day(s)")
        return d
    }

    /** 关闭后台定时上传（前台阈值检查不受影响，由 JS 侧开关控制） */
    @JvmStatic
    fun cancel(ctx: Context) {
        prefs(ctx).edit().putBoolean(KEY_ENABLED, false).apply()
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        if (am != null) {
            am.cancel(pendingIntent(ctx))
        }
        Log.i(TAG, "cancelled")
    }

    /**
     * 开机 / 应用更新后恢复闹钟。
     * AlarmManager 的注册是进程内的，设备重启后会全部丢失，
     * 所以必须靠 BOOT_COMPLETED 重新注册，否则「每天自动备份」会在重启后静默失效。
     */
    @JvmStatic
    fun rescheduleIfEnabled(ctx: Context) {
        if (!isEnabled(ctx)) return
        val d = getDays(ctx)
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val pi = pendingIntent(ctx)
        am.cancel(pi)
        am.setInexactRepeating(
            AlarmManager.ELAPSED_REALTIME_WAKEUP,
            System.currentTimeMillis() + d * DAY_MS, d * DAY_MS, pi
        )
        Log.i(TAG, "rescheduled after boot, every " + d + " day(s)")
    }

    /** 配置存的文件名与连接参数键（后台闹钟直接读这些，不再经过 WebView） */
    private const val PAYLOAD_FILE = "auto_payload.json"
    const val K_BASE = "baseUrl"
    const val K_DIR = "dir"
    const val K_FILE = "filename"
    const val K_USER = "username"
    const val K_PASS = "password"
    const val K_SELF = "selfSigned"

    private fun pendingIntent(ctx: Context): PendingIntent {
        val i = Intent(ctx.applicationContext, AutoUploadReceiver::class.java)
        i.action = AutoUploadReceiver.ACTION_RUN
        // FLAG_IMMUTABLE 是 Android 12+ 的强制要求；旧系统不认识该标志会被忽略
        return PendingIntent.getBroadcast(
            ctx.applicationContext, REQUEST_CODE, i,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    // ============================================================
    // 备份载荷缓存（供后台闹钟读取）
    // ============================================================

    /**
     * 写入待上传的备份内容与连接参数。
     *
     * 为什么必须落盘而不能存在内存里：
     *  闹钟唤醒时进程可能刚被系统新建起来（甚至应用从没启动过），
     *  任何内存态的东西都不存在。只有文件 + SharedPreferences 是可靠的。
     *
     * 采用「先写临时文件再原子改名」，避免上传恰好读到半截 JSON。
     */
    @JvmStatic
    @Synchronized
    fun savePayload(
        ctx: Context, content: String,
        base: String?, dir: String?, filename: String?,
        username: String?, password: String?, selfSigned: Boolean
    ) {
        val f = payloadFile(ctx)
        val tmp = File(f.parentFile, PAYLOAD_FILE + ".tmp")
        FileOutputStream(tmp).use { fos ->
            fos.write(content.toByteArray(StandardCharsets.UTF_8))
            fos.flush()
            fos.fd.sync()
        }
        if (f.exists() && !f.delete()) {
            // 删不掉旧文件时只能退回直接覆盖 rename 的失败风险
            Log.w(TAG, "old payload not deleted, overwriting directly")
        }
        if (!tmp.renameTo(f)) {
            throw java.io.IOException("无法写入备份缓存")
        }
        prefs(ctx).edit()
            .putString(K_BASE, base ?: "")
            .putString(K_DIR, dir ?: "")
            .putString(K_FILE, filename ?: "")
            .putString(K_USER, username ?: "")
            .putString(K_PASS, password ?: "")
            .putBoolean(K_SELF, selfSigned)
            .apply()
    }

    /** 读取缓存的备份内容；不存在或为空返回 null */
    @JvmStatic
    @Synchronized
    fun readPayload(ctx: Context): String? {
        val f = payloadFile(ctx)
        if (!f.exists() || f.length() == 0L) return null
        return try {
            val raw = ByteArray(f.length().toInt())
            FileInputStream(f).use { fis ->
                var off = 0
                while (off < raw.size) {
                    val n = fis.read(raw, off, raw.size - off)
                    if (n < 0) break
                    off += n
                }
                if (off == 0) null else String(raw, 0, off, StandardCharsets.UTF_8)
            }
        } catch (e: Exception) {
            Log.w(TAG, "read payload failed: " + e.message)
            null
        }
    }

    /** 清空缓存（关闭自动上传或用户手动清空配置时调用，避免残留旧数据被误传） */
    @JvmStatic
    @Synchronized
    fun clearPayload(ctx: Context) {
        try {
            val f = payloadFile(ctx)
            if (f.exists() && !f.delete()) Log.w(TAG, "clear payload failed")
        } catch (ignored: Exception) {
            // ignore
        }
        prefs(ctx).edit()
            .remove(K_BASE).remove(K_DIR).remove(K_FILE)
            .remove(K_USER).remove(K_PASS).remove(K_SELF)
            .apply()
    }

    private fun payloadFile(ctx: Context): File {
        val dir = File(ctx.applicationContext.filesDir, "autobackup")
        if (!dir.exists() && !dir.mkdirs()) Log.w(TAG, "mkdirs failed: " + dir)
        return File(dir, PAYLOAD_FILE)
    }

    /** 记录一次后台执行的结果，供设置页展示 */
    @JvmStatic
    fun recordResult(ctx: Context, ok: Boolean, msg: String, at: Long) {
        prefs(ctx).edit()
            .putBoolean(KEY_LAST_MSG + "Ok", ok)
            .putString(KEY_LAST_MSG, msg)
            .putLong(KEY_LAST_NATIVE, if (ok) at else 0L)
            .apply()
    }
}
