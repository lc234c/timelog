/* 原生安卓（Capacitor）桥接层
 * 在原生壳内为「备份 / 导入」提供原生实现；
 * 浏览器 / PWA 等非原生环境自动降级为 08-ui.js 中的原有 Web 逻辑。
 */
(function () {
    'use strict';
    var isNative = !!(window.Capacitor &&
        window.Capacitor.isNativePlatform &&
        window.Capacitor.isNativePlatform());

    function plugin() {
        try {
            return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.BackupPlugin;
        } catch (e) { return null; }
    }

    function webdavPlugin() {
        try {
            return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WebDavPlugin;
        } catch (e) { return null; }
    }

    var NativeBridge = {
        get isNative() { return isNative; },
        available: function () { return isNative && !!plugin(); },

        saveBackup: function (filename, content) {
            return plugin().saveBackup({ filename: filename, content: content })
                .then(function (r) { return { ok: true, path: r.path, filename: r.filename }; })
                .catch(function (e) {
                    return { ok: false, reason: (e && e.message) ? e.message : String(e) };
                });
        },

        shareBackup: function (filename, content) {
            return plugin().shareBackup({ filename: filename, content: content })
                .then(function () { return { ok: true }; })
                .catch(function (e) {
                    return { ok: false, reason: (e && e.message) ? e.message : String(e) };
                });
        },

        pickBackup: function () {
            return plugin().pickBackup({})
                .then(function (r) { return { ok: true, content: r.content || '', name: r.name || '' }; })
                .catch(function (e) {
                    var msg = (e && e.message) ? e.message : String(e);
                    return { ok: false, cancelled: /cancel/i.test(msg), reason: msg };
                });
        },

        consumePendingImport: function () {
            return plugin().consumePendingImport({})
                .then(function (r) { return { content: r.content || '', available: !!r.available }; })
                .catch(function () { return { content: '', available: false }; });
        },

        /* ---- WebDAV 云备份（第一阶段：测试连接 / 上传 / 下载）----
         * WebDAV 依赖 PROPFIND / MKCOL 等非标准动词 + Authorization 头，
         * 浏览器同源策略与 CORS 会直接拦截，故只能走原生插件。 */
        webdavAvailable: function () { return isNative && !!webdavPlugin(); },

        /* 统一：所有 WebDAV 调用都 resolve 成 {ok:...}，绝不 reject，
         * 便于调用方统一处理而不必写 try/catch。 */
        webdavTest: function (cfg) {
            var p = webdavPlugin();
            if (!p) return Promise.resolve({ ok: false, reason: '当前环境不支持 WebDAV（仅安卓 App 内可用）' });
            return p.testConnection(cfg)
                .then(function (r) { return { ok: true, status: r.status, message: r.message, dirCreated: !!r.dirCreated }; })
                .catch(function (e) {
                    return { ok: false, reason: (e && e.message) ? e.message : String(e), code: (e && e.code) || '' };
                });
        },

        webdavUpload: function (cfg, content) {
            var p = webdavPlugin();
            if (!p) return Promise.resolve({ ok: false, reason: '当前环境不支持 WebDAV（仅安卓 App 内可用）' });
            var args = {
                baseUrl: cfg.baseUrl, dir: cfg.dir, filename: cfg.filename,
                username: cfg.username, password: cfg.password,
                allowSelfSigned: !!cfg.allowSelfSigned, content: content
            };
            return p.upload(args)
                .then(function (r) { return { ok: true, status: r.status, bytes: r.bytes }; })
                .catch(function (e) {
                    return { ok: false, reason: (e && e.message) ? e.message : String(e), code: (e && e.code) || '' };
                });
        },

        webdavDownload: function (cfg) {
            var p = webdavPlugin();
            if (!p) return Promise.resolve({ ok: false, reason: '当前环境不支持 WebDAV（仅安卓 App 内可用）' });
            var args = {
                baseUrl: cfg.baseUrl, dir: cfg.dir, filename: cfg.filename,
                username: cfg.username, password: cfg.password,
                allowSelfSigned: !!cfg.allowSelfSigned
            };
            return p.download(args)
                .then(function (r) { return { ok: true, status: r.status, content: r.content || '' }; })
                .catch(function (e) {
                    return { ok: false, reason: (e && e.message) ? e.message : String(e), code: (e && e.code) || '' };
                });
        },

        /** 列举云端的备份文件，返回文件名数组（供「下载恢复」自动取最新一份） */
        webdavList: function (cfg) {
            var p = webdavPlugin();
            if (!p) return Promise.resolve({ ok: false, reason: '当前环境不支持 WebDAV（仅安卓 App 内可用）' });
            var args = {
                baseUrl: cfg.baseUrl, dir: cfg.dir, username: cfg.username, password: cfg.password,
                allowSelfSigned: !!cfg.allowSelfSigned
            };
            return p.listFiles(args)
                .then(function (r) { return { ok: true, status: r.status, files: r.files || [] }; })
                .catch(function (e) {
                    return { ok: false, reason: (e && e.message) ? e.message : String(e) };
                });
        },

        /* ---- 后台定时上传（AlarmManager）----
         * JS 定时器在后台会被冻结，真正的定时必须由原生闹钟接管。
         * 这三个方法分别对应：改频率 / 刷新缓存载荷 / 读状态。 */

        /** 注册或取消原生闹钟。days 为 0 表示关闭 */
        webdavAutoSchedule: function (enabled, days) {
            var p = webdavPlugin();
            if (!p) return Promise.resolve({ ok: false, reason: 'not supported' });
            return p.setAutoBackup({ enabled: !!enabled, days: days | 0 })
                .then(function (r) { return { ok: true, days: r.days }; })
                .catch(function (e) {
                    return { ok: false, reason: (e && e.message) ? e.message : String(e) };
                });
        },

        /** 把备份内容与连接参数写入原生缓存，供后台闹钟读取 */
        webdavAutoCache: function (cfg, content) {
            var p = webdavPlugin();
            if (!p) return Promise.resolve({ ok: false });
            var args = {
                baseUrl: cfg.baseUrl, dir: cfg.dir, filename: cfg.filename,
                username: cfg.username, password: cfg.password,
                allowSelfSigned: !!cfg.allowSelfSigned, content: content
            };
            return p.cacheAutoPayload(args)
                .then(function () { return { ok: true }; })
                .catch(function (e) {
                    return { ok: false, reason: (e && e.message) ? e.message : String(e) };
                });
        },

        /** 关闭闹钟并清空原生缓存 */
        webdavAutoClear: function () {
            var p = webdavPlugin();
            if (!p) return Promise.resolve({ ok: false });
            return p.clearAutoBackup()
                .then(function () { return { ok: true }; })
                .catch(function () { return { ok: false }; });
        },

        /** 读取原生闹钟的当前状态（用于设置页展示） */
        webdavAutoStatus: function () {
            var p = webdavPlugin();
            if (!p) return Promise.resolve({ ok: false, enabled: false, days: 1 });
            return p.autoBackupStatus()
                .then(function (r) {
                    return {
                        ok: true, enabled: !!r.enabled, days: r.days || 1,
                        lastNativeAt: r.lastNativeAt || 0,
                        lastMsg: r.lastMsg || '',
                        hasPayload: !!r.hasPayload
                    };
                })
                .catch(function () { return { ok: false, enabled: false, days: 1 }; });
        }
    };

    window.NativeBridge = NativeBridge;

    /* ============================================================
     * 系统返回键支持（安卓原生返回键 → 逐级返回，而非直接退出）
     * - Web 端在「有弹窗打开」或「不在默认 tab」时，通过 setBackEnabled 通知原生
     * - 原生 onBackPressed 据此把返回键交给 __doSystemBack 处理：
     *   依次关闭最上层弹窗 / 切回默认 tab，否则才允许退出应用
     * ============================================================ */
    function isDefaultTab() {
        var active = document.querySelector('.tabbar-item.active');
        return !active || active.getAttribute('data-tab') === 'tabPunch';
    }

    // 全页层（设置页 / 工资设置页）通过 style.display 切换显示，并非 .modal-mask，
    // 需独立检测，否则打开这些页时系统返回键不会被接管（直接退出应用）。
    function isPageVisible(id) {
        try {
            var el = document.getElementById(id);
            if (!el) return false;
            return getComputedStyle(el).display !== 'none';
        } catch (e) { return false; }
    }

    function syncBackEnabled() {
        if (!(window.NativeBridge && NativeBridge.available())) return;
        try {
            var anyModal = !!document.querySelector('.modal-mask.show');
            var anyPage = isPageVisible('settingsPage') || isPageVisible('salarySettingsPage');
            var enabled = anyModal || anyPage || !isDefaultTab();
            window.Capacitor.Plugins.BackupPlugin.setBackEnabled({ value: enabled });
        } catch (e) { /* 原生插件尚未就绪时忽略 */ }
    }
    // 暴露给页面打开/关闭逻辑，用于在打开/关闭全页层时主动同步返回键状态
    window.__syncBackEnabled = syncBackEnabled;

    // 系统返回键统一入口：最上层弹窗 → 工资设置页 → 设置页 → 切回默认 tab → 退出
    window.__doSystemBack = function () {
        var modals = document.querySelectorAll('.modal-mask.show');
        if (modals.length) {
            var top = modals[modals.length - 1];
            var el = document.getElementById(top.id);
            if (el) el.classList.remove('show');
            syncBackEnabled();
            return;
        }
        if (isPageVisible('salarySettingsPage')) {
            if (typeof window.closeSalarySettings === 'function') window.closeSalarySettings();
            syncBackEnabled();
            return;
        }
        if (isPageVisible('settingsPage')) {
            if (typeof window.closeSettings === 'function') window.closeSettings();
            syncBackEnabled();
            return;
        }
        if (!isDefaultTab()) {
            var punch = document.querySelector('.tabbar-item[data-tab="tabPunch"]');
            if (punch) punch.click();
        }
    };

    // 监听所有弹窗与底部 tab 的 class 变化，自动同步返回键可用状态
    document.querySelectorAll('.modal-mask').forEach(function (m) {
        new MutationObserver(syncBackEnabled).observe(m, { attributes: true, attributeFilter: ['class'] });
    });
    document.querySelectorAll('.tabbar-item').forEach(function (t) {
        new MutationObserver(syncBackEnabled).observe(t, { attributes: true, attributeFilter: ['class'] });
    });
    syncBackEnabled();
})();
