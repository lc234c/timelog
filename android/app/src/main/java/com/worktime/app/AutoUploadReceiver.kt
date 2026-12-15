package com.worktime.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.PowerManager
import android.util.Log

/**
 * 闹钟唤醒入口：到点后由原生直接完成一次上传。
 *
 * 为什么这里没有 WebView、也没有 PluginCall：
 *  BroadcastReceiver 被拉起时，进程可能刚被系统新建，WebView 从未初始化，
 *  JS 上下文根本不存在。所有需要的数据都必须已经落盘 —— 由
 *  AutoBackupScheduler.savePayload 在前台（用户打开 App / 打卡）时准备好。
 *
 * 线程：onReceive 在主线程，且系统要求10 秒内返回（超时抛 ANR）。
 *  网络 IO 必须丢到子线程，故用 goAsync() 拿PendingResult 延长生命周期。
 */
class AutoUploadReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "AutoUpload"
        /** 闹钟广播的自定义 action；同时也是开机恢复时用的 action */
        const val ACTION_RUN = "com.worktime.app.AUTO_UPLOAD"
        const val ACTION_BOOT = "com.worktime.app.AUTO_UPLOAD_BOOT"

        /**
         * 真正干活的同步逻辑，单独抽出便于桩环境直接测（不依赖 BroadcastReceiver 生命周期）
         */
        @JvmStatic
        fun doUpload(ctx: Context) {
            if (!AutoBackupScheduler.isEnabled(ctx)) {
                Log.i(TAG, "disabled, skip")
                return
            }
            val sp: SharedPreferences = AutoBackupScheduler.prefs(ctx)
            val base = sp.getString(AutoBackupScheduler.K_BASE, "") ?: ""
            val dir = sp.getString(AutoBackupScheduler.K_DIR, "") ?: ""
            val file = sp.getString(AutoBackupScheduler.K_FILE, "") ?: ""
            val user = sp.getString(AutoBackupScheduler.K_USER, "") ?: ""
            val pass = sp.getString(AutoBackupScheduler.K_PASS, "") ?: ""
            val self = sp.getBoolean(AutoBackupScheduler.K_SELF, false)

            if (base.isEmpty() || user.isEmpty()) {
                Log.i(TAG, "no config cached, skip")
                return
            }
            val payload = AutoBackupScheduler.readPayload(ctx)
            if (payload.isNullOrEmpty()) {
                Log.i(TAG, "no payload cached, skip")
                return
            }

            val r = WebDavPlugin.uploadDirect(base, dir, file, payload, user, pass, self)
            val now = System.currentTimeMillis()
            if (r.ok) {
                AutoBackupScheduler.recordResult(ctx, true, "已上传", now)
                Log.i(TAG, "background upload ok, " + payload.length + " bytes")
            } else {
                AutoBackupScheduler.recordResult(ctx, false, r.message, now)
                Log.w(TAG, "background upload failed: " + r.message)
            }
        }
    }

    override fun onReceive(context: Context?, intent: Intent?) {
        val action = intent?.action
        val ctx = context?.applicationContext ?: return

        /* 开机 / 应用更新：AlarmManager 的注册在重启后会全部丢失，
         * 这里只重新注册，不做上传（此刻用户可能还没同意任何权限、也不该在此刻传数据）。 */
        if (Intent.ACTION_BOOT_COMPLETED == action
            || Intent.ACTION_MY_PACKAGE_REPLACED == action
            || ACTION_BOOT == action
        ) {
            AutoBackupScheduler.rescheduleIfEnabled(ctx)
            return
        }
        // 自定义 action 才触发上传；其余未知 action 一律忽略
        if (ACTION_RUN != action) {
            Log.w(TAG, "unknown action: " + action)
            return
        }

        val pending = goAsync()
        val appCtx = ctx
        Thread({
            /* 上传期间若设备息屏进入 Doze，CPU 会被挂起导致 socket 半途断开。
             * 持一个短时的 PARTIAL_WAKE_LOCK 把它顶住；不释放会泄漏，
             * 故必须放在 finally 里。 */
            var wl: PowerManager.WakeLock? = null
            try {
                val pm = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
                if (pm != null) {
                    wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "WorkTime:autoUpload")
                    // setReferenceCounted(false)：acquire 一次即可，避免多次 release 崩溃
                    wl.setReferenceCounted(false)
                    wl.acquire(60 * 1000L)
                }
                doUpload(appCtx)
            } catch (t: Throwable) {
                // 绝不能把异常抛回系统，否则会留下「应用崩溃」的记录
                Log.w(TAG, "upload crashed: " + t)
            } finally {
                if (wl != null && wl.isHeld) {
                    try {
                        wl.release()
                    } catch (ignored: Exception) {
                        // ignore
                    }
                }
                pending.finish()
            }
        }, "auto-upload").start()
    }
}
