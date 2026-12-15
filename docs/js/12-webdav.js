/* WebDAV 云端备份（第一阶段：配置 / 测试连接 / 立即上传 / 立即下载恢复）
 *
 * 设计要点：
 *  - 上传内容复用 App.ui.buildBackupJSON()，与「保存到本地」完全同一份载荷，
 *    包含打卡 / 工资配置 / 工资条 / 加班 / 请假 / 节假日 / 排班等全部数据。
 *    注意不能用「只含打卡数据」的那种序列化，否则会漏掉工资 / 加班 / 请假等模块。
 *  - 恢复复用 safeParseImport() + applyImportData()，沿用既有的校验与二次确认逻辑。
 *  - WebDAV 只在原生 App 内可用（浏览器环境被 CORS 阻断），非原生环境隐藏入口。
 */
(function () {
    'use strict';
    const { store, CONST } = App;
    const UI = App.ui;

    const KEY = CONST.KEY;
    /* 留空 = 由原生按日期自动命名（工时记录备份_YYYYMMDD_HHmm.json）。
     * 必须保持空串：一旦这里填了非空默认名，原生内部的 defaultWebDavName()
     * （带日期）就永远不被触发，云端只会生成固定名、无法累积历史。 */
    const DEFAULT_FILENAME = '';

    /* 上传体积上限：与原生侧 MAX_UPLOAD_BYTES(8MB) 保持一致，
     * 超限时提示改用「保存到本地」，避免大字符串跨 Bridge 传输导致卡死 */
    const MAX_BYTES = 8 * 1024 * 1024;

    let status = 'off';       // off | ok | error | testing | busy
    let lastError = '';
    let lastSyncAt = 0;
    let lastAction = '';      // 最近一次动作：upload | download
    let uploading = false;
    let downloading = false;

    /* ---------- 同步时间持久化 ----------
     * lastSyncAt / lastAction 原本是纯内存变量，重启后归零，
     * 表现为「备份完能看到时间，退出重进就变成『尚未同步』」——
     * 云端明明是最新的，界面却说没同步过，用户会以为备份丢了。
     * 所以必须落盘。存成 {at, action} 一个 JSON，比拆两个键少一次 IO。 */
    function loadSyncState() {
        const v = store.readJSON(KEY.webdavLastSync, null);
        if (!v || !isFinite(v.at) || v.at <= 0) return;
        lastSyncAt = v.at;
        lastAction = v.action === 'download' ? 'download' : 'upload';
    }

    function saveSyncState() {
        store.writeJSON(KEY.webdavLastSync, { at: lastSyncAt, action: lastAction || 'upload' });
    }

    /* ---------- 自动上传 ----------
     * 两层机制：
     *  A. 前台时间闸门（本文件的逻辑）：距上次成功上传超过 N 天、或云端从未同步过
     *     就传。打开 App 和打卡时各检查一次。
     *  B. 后台原生闹钟（AlarmManager）：App 不在前台时，靠原生定时唤醒上传。
     *
     * 为什么要 A、B 两层：
     *   只有 A —— App 关一周就一周不备份；
     *   只有 B —— 闹钟在国产 ROM 上常被延迟或静默清除，且失败没有重试机会。
     *   两者互补：闹钟负责「用户不开App 时也传」，前台闸门负责兜底与重试。
     *
     * lastAutoAt 落盘持久化：若只放内存，重开 App 会把时间闸门重置，
     * 用户一天开三次 App 就会连传三次。 */
    let autoUploading = false;

    const autoEnabled = () => {
        const v = store.read(KEY.webdavAuto, null);
        /* 未设置时用默认值（开启）；显式写过 '0' 才算关闭 */
        return v === null || v === undefined ? CONST.AUTO_UPLOAD_DEFAULT : v === '1';
    };

    /** 间隔天数：夹在 [1, 30]，非法值回落到 1，避免出现「0 天 = 每毫秒传一次」 */
    function autoDays() {
        const v = parseInt(store.read(KEY.webdavDays, '1'), 10);
        if (!isFinite(v)) return 1;
        return Math.min(Math.max(v, CONST.AUTO_UPLOAD_MIN_DAYS), CONST.AUTO_UPLOAD_MAX_DAYS);
    }

    function setAutoEnabled(on) {
        store.write(KEY.webdavAuto, on ? '1' : '0');
        /* 开关变了必须立刻同步给原生：否则用户关了开关，闹钟还在后台默默传 */
        if (on) syncNativeSchedule();
        else if (NativeBridge.webdavAutoClear) NativeBridge.webdavAutoClear();
        refreshAutoTip();
    }

    function setAutoDays(days) {
        const d = Math.min(Math.max(parseInt(days, 10) || 1, CONST.AUTO_UPLOAD_MIN_DAYS),
            CONST.AUTO_UPLOAD_MAX_DAYS);
        store.write(KEY.webdavDays, String(d));
        syncNativeSchedule();
        refreshAutoTip();
        return d;
    }

    /**
     * 把「开关 + 天数」同步到原生闹钟，并顺手刷新一次缓存载荷。
     * 只在原生环境有意义，浏览器端直接跳过。
     */
    function syncNativeSchedule() {
        if (!supported() || !NativeBridge.webdavAutoSchedule) return Promise.resolve(false);
        const cfg = loadCfg();
        if (!autoEnabled() || !cfg || !cfg.baseUrl) {
            return NativeBridge.webdavAutoClear().then(() => false);
        }
        return NativeBridge.webdavAutoSchedule(true, autoDays())
            .then(() => cacheNativePayload(cfg))
            .then(() => true);
    }

    /**
     * 把当前备份内容 + 连接参数写入原生缓存。
     * 闹钟唤醒时 WebView 早已不存在，只能靠这份落盘数据。
     */
    function cacheNativePayload(cfg) {
        if (!supported() || !NativeBridge.webdavAutoCache) return Promise.resolve(false);
        cfg = cfg || loadCfg();
        if (!cfg || !cfg.baseUrl) return Promise.resolve(false);
        try {
            /* 强制空文件名：与上传一致，始终由原生按日期命名（忽略历史/默认固定名） */
            const cacheCfg = Object.assign({}, cfg, { filename: '' });
            return NativeBridge.webdavAutoCache(cacheCfg, UI.buildBackupJSON())
                .then(() => true)
                .catch(() => false);
        } catch (e) {
            return Promise.resolve(false);
        }
    }

    /* 上次自动上传时间（毫秒，0 = 从未自动上传过） */
    function lastAutoAt() {
        const v = parseInt(store.read(KEY.webdavLastAuto, '0'), 10);
        return isFinite(v) && v > 0 ? v : 0;
    }

    /**
     * 判断此刻是否该自动上传。
     * @param {boolean} force true = 启动兜底，不看时间只看「是否从未同步过」
     */
    function shouldAutoUpload(force) {
        if (!autoEnabled()) return false;
        const cfg = loadCfg();
        /* 没配置 / 环境不支持 → 不动作，避免无谓的失败提示 */
        if (!cfg || !cfg.baseUrl || !supported()) return false;
        if (autoUploading || uploading) return false;

        const last = lastAutoAt();
        if (force) return last === 0;
        return (Date.now() - last) >= (autoDays() * CONST.DAY_MS);
    }

    /**
     * 执行一次自动上传（静默）。无论成败都会写入 lastAutoAt 以避免
     * 「反复失败却每次都重试」把流量耗光；下一次要等满设定天数。
     * @returns {boolean} 是否真的上传了
     */
    function autoUploadOnce(force) {
        if (!shouldAutoUpload(force)) return false;
        const cfg = loadCfg();
        autoUploading = true;
        refreshAutoTip();
        return uploadNow(cfg)
            .then((ok) => {
                /* 失败也记时间戳：网络不通时不该每开一次 App 就重试一次 */
                store.write(KEY.webdavLastAuto, String(Date.now()));
                if (ok) UI.showToast('☁️ 已自动上传到云端');
                return ok;
            })
            .catch(() => false)
            .then((ok) => {
                autoUploading = false;
                refreshAutoTip();
                refreshStatus();
                return !!ok;
            });
    }

    /** 打卡 / 补卡成功后调用：刷新原生缓存，并检查时间闸门 */
    function notifyPunch() {
        /* 先刷缓存再判断是否要传：即使这次没到阈值、不上传，
         * 闹钟下次唤醒时也应该传的是刚刚打卡后的数据 */
        cacheNativePayload();
        refreshAutoTip();
        return autoUploadOnce(false);
    }

    /** App 启动时调用：先同步闹钟与缓存，云端从未同步过则兜底传一次 */
    function autoUploadOnLaunch() {
        refreshAutoTip();
        /* 后台闹钟在上次退出后可能已经成功上传过（JS 完全不知情）。
         * 若原生记录的时间戳比本地新，以它为准更新「上次同步时间」，
         * 否则界面会显示一个旧时间 —— 用户以为没备份，其实刚传过。 */
        adoptNativeSyncTime();
        /* 开机/进程被杀后闹钟注册会丢，每次启动都重新注册一次。
         * AlarmManager 同一 PendingIntent 是覆盖式的，重复注册不会产生多个闹钟。 */
        syncNativeSchedule();
        return autoUploadOnce(true);
    }

    /** 用原生的 lastNativeAt 校准「上次同步时间」 */
    function adoptNativeSyncTime() {
        if (!supported() || !NativeBridge.webdavAutoStatus) return Promise.resolve(false);
        return NativeBridge.webdavAutoStatus().then((s) => {
            nativeStatus = s;
            if (!s || !s.ok) return false;
            const nat = parseInt(s.lastNativeAt, 10) || 0;
            if (nat > 0 && nat > lastSyncAt) {
                lastSyncAt = nat;
                lastAction = 'upload';
                saveSyncState();
                refreshStatus();
                return true;
            }
            return false;
        }).catch(() => false);
    }

    /* 模块加载即读回：设置页入口的状态文案在打开 App 后立即可见，
     * 不能等用户点开弹窗才去读。 */
    loadSyncState();
    const supported = () => !!(window.NativeBridge && NativeBridge.webdavAvailable && NativeBridge.webdavAvailable());

    /* ---------- 配置读写 ---------- */
    function loadCfg() {
        const c = store.readJSON(KEY.webdav, null);
        if (!c || !c.baseUrl) return null;
        return {
            baseUrl: String(c.baseUrl || ''),
            dir: String(c.dir || ''),
            username: String(c.username || ''),
            password: String(c.password || ''),
            /* 用户清空文件名 → 存空串；空串会透传给原生触发按日期命名 */
            filename: String(c.filename || ''),
            allowSelfSigned: !!c.allowSelfSigned
        };
    }
    function saveCfg(c) {
        store.writeJSON(KEY.webdav, c);
        refreshStatus();
    }
    /* 传给原生的参数（只挑插件需要的字段） */
    function nativeArgs(cfg) {
        return {
            baseUrl: cfg.baseUrl,
            dir: cfg.dir,
            /* 空串透传给原生 → 由 native 的 defaultWebDavName() 生成带日期文件名 */
            filename: cfg.filename || '',
            username: cfg.username,
            password: cfg.password,
            allowSelfSigned: !!cfg.allowSelfSigned
        };
    }

    function validate(cfg) {
        if (!cfg) return '请先填写服务器地址';
        if (!cfg.baseUrl) return '请填写服务器地址';
        if (!/^https?:\/\//i.test(cfg.baseUrl.trim())) return '服务器地址必须以 http:// 或 https:// 开头';
        if (!cfg.username) return '请填写用户名';
        if (!cfg.password) return '请填写密码';
        return '';
    }

    function setStatus(s, err) {
        status = s;
        lastError = err || '';
        refreshStatus();
    }

    function fmtTime(ts) {
        if (!ts) return '';
        const d = new Date(ts);
        const p = (n) => String(n).padStart(2, '0');
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
            ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }

    /* ---------- 测试连接 ---------- */
    async function testConnection(cfg) {
        cfg = cfg || loadCfg();
        const err = validate(cfg);
        if (err) { setStatus('error', err); return { ok: false, reason: err }; }
        if (!supported()) {
            const d = diagnose();
            const m = d || '当前环境不支持 WebDAV（仅安卓 App 内可用）';
            setStatus('error', m);
            return { ok: false, reason: m };
        }
        setStatus('testing');
        const r = await NativeBridge.webdavTest(nativeArgs(cfg));
        if (r.ok) {
            setStatus('ok');
            return r;
        }
        setStatus('error', r.reason || '连接失败');
        return r;
    }

    /* ---------- 上传 ---------- */
    async function uploadNow(cfg) {
        cfg = cfg || loadCfg();
        const err = validate(cfg);
        if (err) { UI.showToast('❌ ' + err, true); setStatus('error', err); return false; }
        if (!supported()) { const d = diagnose(); UI.showToast('❌ ' + (d || '当前环境不支持 WebDAV'), true); return false; }
        if (uploading) return false;

        const text = UI.buildBackupJSON();
        const bytes = new Blob([text]).size;
        if (bytes > MAX_BYTES) {
            const m = '备份文件超过 8MB，请改用「保存到本地」';
            UI.showToast('❌ ' + m, true);
            setStatus('error', m);
            return false;
        }

        uploading = true;
        setStatus('busy');
        /* 强制空文件名：无论历史/默认配置如何，始终交由原生按日期命名
         * （工时记录备份_YYYYMMDD_HHmm.json），与发布物 app.min.js 行为一致。 */
        const upArgs = nativeArgs(cfg);
        upArgs.filename = '';
        const r = await NativeBridge.webdavUpload(upArgs, text);
        uploading = false;

        if (r.ok) {
            lastSyncAt = Date.now();
            lastAction = 'upload';
            saveSyncState();
            setStatus('ok');
            UI.markBackedUp();
            UI.showToast('✅ 已上传到云端（' + Math.round(bytes / 1024) + ' KB）');
            /* 顺手刷新原生缓存：闹钟下次唤醒时传的是「此刻的最新数据」，
             * 而不是上次打开 App 时的快照 */
            cacheNativePayload(cfg);
            return true;
        }
        setStatus('error', r.reason || '上传失败');
        UI.showToast('❌ 上传失败：' + (r.reason || '未知错误'), true);
        return false;
    }

    /* ---------- 下载并恢复 ---------- */
    async function downloadNow(cfg) {
        cfg = cfg || loadCfg();
        const err = validate(cfg);
        if (err) { UI.showToast('❌ ' + err, true); setStatus('error', err); return false; }
        if (!supported()) { const d = diagnose(); UI.showToast('❌ ' + (d || '当前环境不支持 WebDAV'), true); return false; }
        if (downloading) return false;

        downloading = true;
        setStatus('busy');
        const r = await NativeBridge.webdavDownload(nativeArgs(cfg));
        downloading = false;

        if (!r.ok) {
            setStatus('error', r.reason || '下载失败');
            UI.showToast('❌ 下载失败：' + (r.reason || '未知错误'), true);
            return false;
        }

        /* 先解析并做基本体检，避免用一份空/损坏的备份覆盖本机数据。
         * applyImportData 内部还有 confirm() 二次确认。 */
        let obj;
        try {
            obj = UI.safeParseImport(r.content);
        } catch (e) {
            const m = '云端备份解析失败：' + (e && e.message ? e.message : e);
            setStatus('error', m);
            UI.showToast('❌ ' + m, true);
            return false;
        }
        if (!obj || typeof obj !== 'object') {
            const m = '云端备份格式不正确';
            setStatus('error', m);
            UI.showToast('❌ ' + m, true);
            return false;
        }
        const raw = (obj.data && typeof obj.data === 'object') ? obj.data : obj;
        const dayCount = Object.keys(raw || {}).length;
        if (!dayCount) {
            const m = '云端备份里没有打卡记录，为避免覆盖本机数据已取消恢复';
            setStatus('error', m);
            UI.showToast('❌ ' + m, true);
            return false;
        }

        /* applyImportData 会自己弹确认框；用户点「取消」时它返回 {ok:false,cancelled:true}，
         * 此时绝不能报成功，否则界面显示「已从云端恢复」但数据根本没变。 */
        const applied = UI.applyImportData(obj);
        if (!applied || !applied.ok) {
            if (applied && applied.cancelled) {
                setStatus('ok');   /* 主动取消不算错误，状态保持上一次结果 */
                return false;
            }
            const m = (applied && applied.reason) ? applied.reason : '恢复失败';
            setStatus('error', m);
            UI.showToast('❌ ' + m, true);
            return false;
        }
        lastSyncAt = Date.now();
        lastAction = 'download';
        saveSyncState();
        setStatus('ok');
        return true;
    }

    /* ---------- 状态展示 ---------- */
    /* 诊断信息：入口不再因「插件缺失」而隐藏，否则真机出问题时用户完全无从下手。
     * 这里把失败原因直接写进设置页那一行。 */
    function diagnose() {
        if (!window.Capacitor) return '未检测到原生容器';
        if (!(window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())) {
            return '当前是浏览器环境（WebDAV 仅 App 内可用）';
        }
        if (!window.Capacitor.Plugins) return '原生桥未就绪';
        if (!window.Capacitor.Plugins.WebDavPlugin) {
            /* 这说明 APK 是旧版本（未含 WebDavPlugin），需要重新编译安装 */
            return '插件未注册，请重装';
        }
        return '';
    }

    function statusText() {
        const d = diagnose();
        if (d) return d;
        if (status === 'testing') return '正在测试连接…';
        if (status === 'busy') return lastAction === 'download' ? '正在从云端恢复…' : '正在上传…';
        if (status === 'error') return lastError || '同步出错';
        const cfg = loadCfg();
        if (!cfg) return '未配置';
        if (!lastSyncAt) return '已配置，尚未同步';
        return (lastAction === 'download' ? '已从云端恢复 ' : '已上传 ') + fmtTime(lastSyncAt);
    }

    /* 自动上传状态文案（设置页弹窗内的提示行用） */
    function autoTipText() {
        if (!autoEnabled()) return '自动上传：已关闭';
        const cfg = loadCfg();
        if (!cfg || !cfg.baseUrl) return '自动上传：开启（需先完成配置）';
        if (autoUploading) return '自动上传：正在上传…';
        const d = autoDays();
        const last = lastAutoAt();
        if (!last) return '自动上传：开启 · 每 ' + d + ' 天 · 打开 App 时自动同步';
        const left = d * CONST.DAY_MS - (Date.now() - last);
        if (left <= 0) return '自动上传：开启 · 每 ' + d + ' 天 · 下次打卡时同步';
        return '自动上传：开启 · 每 ' + d + ' 天 · 约 ' + Math.ceil(left / CONST.DAY_MS) + ' 天后同步';
    }

    function refreshAutoTip() {
        const el = document.getElementById('webdavAutoTip');
        if (el) el.textContent = autoTipText();
        /* 天数选择器上的「N 天」文案跟着开关状态走 */
        const dl = document.getElementById('webdavAutoDaysLabel');
        if (dl) dl.style.opacity = autoEnabled() ? '1' : '0.4';
    }

    /** 把间隔天数写进弹窗里的选择器 */
    function syncDaysPicker() {
        const sel = document.getElementById('webdavAutoDays');
        if (!sel) return;
        sel.value = String(autoDays());
        refreshAutoTip();
    }

    /** 原生闹钟当前状态（用于「上次后台同步」展示） */
    let nativeStatus = null;
    function loadNativeStatus() {
        if (!supported() || !NativeBridge.webdavAutoStatus) return Promise.resolve(null);
        return NativeBridge.webdavAutoStatus().then((s) => { nativeStatus = s; return s; })
            .catch(() => null);
    }

    /* 刷新设置页里的状态行（入口始终可见，异常状态用红色标出） */
    function refreshStatus() {
        const valEl = document.getElementById('webdavVal');
        const d = diagnose();
        if (valEl) {
            valEl.textContent = statusText();
            valEl.style.color = (d || status === 'error') ? 'var(--danger, #ff3b30)'
                : (status === 'ok' ? 'var(--success, #34c759)' : '');
        }
    }

    /* ---------- 设置弹窗 ---------- */
    function openConfig() {
        if (!supported()) { const d = diagnose(); UI.showToast('❌ ' + (d || '当前环境不支持 WebDAV'), true); return; }
        const cfg = loadCfg() || {
            baseUrl: '', dir: '', username: '', password: '',
            filename: '', allowSelfSigned: false
        };
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        set('webdavUrl', cfg.baseUrl);
        set('webdavDir', cfg.dir);
        set('webdavUser', cfg.username);
        set('webdavPwd', cfg.password);
        set('webdavFile', cfg.filename);
        const ss = document.getElementById('webdavSelfSigned');
        if (ss) ss.checked = !!cfg.allowSelfSigned;
        const tip = document.getElementById('webdavTip');
        if (tip) tip.textContent = '状态：' + statusText();
        refreshAutoTip();
        toggleActions();
        UI.openModal('webdavConfigModal');

        /* 弹窗先按 WebView 侧的值显示，随后用原生状态校正。
         *
         * 为什么必须以原生为准：
         *   「开关 + 间隔天数」存在两处 —— WebView 的 localStorage（给界面读）
         *   和原生 SharedPreferences（给闹钟读）。每次改动都会同步一次，
         *   但只要某次同步失败（进程被杀、桥接异常），两边就会不一致。
         *   此时若界面仍显示 WebView 的值，用户看到的「每 3 天」可能是假的，
         *   而闹钟实际根本没注册 —— 界面在骗人，比不显示更糟。
         *
         * 所以这里读原生状态回填；发现不一致时顺手把 WebView 侧也修正。 */
        adoptNativeState();
    }

    /**
     * 读原生闹钟状态，校正界面与 WebView 侧的开关 / 天数。
     * 非原生环境或读取失败时静默返回，绝不影响弹窗正常打开。
     */
    function adoptNativeState() {
        if (!supported() || !NativeBridge.webdavAutoStatus) return Promise.resolve(null);
        return NativeBridge.webdavAutoStatus().then((s) => {
            nativeStatus = s;
            if (!s || !s.ok) return s;

            const d = Math.min(Math.max(parseInt(s.days, 10) || 1, CONST.AUTO_UPLOAD_MIN_DAYS),
                CONST.AUTO_UPLOAD_MAX_DAYS);

            /* 原生 enabled=false 但 WebView 记着开启 → 闹钟实际没注册，
             * 以原生为准把开关关掉，并清掉过期的天数记录 */
            if (!s.enabled && autoEnabled()) {
                store.write(KEY.webdavAuto, '0');
                const box = document.getElementById('webdavAutoUpload');
                if (box) box.checked = false;
            } else if (s.enabled && !autoEnabled()) {
                /* 反向：原生开着但界面记着关闭，同样以原生为准 */
                store.write(KEY.webdavAuto, '1');
                const box = document.getElementById('webdavAutoUpload');
                if (box) box.checked = true;
            }

            if (autoEnabled() && d !== autoDays()) {
                store.write(KEY.webdavDays, String(d));
                const sel = document.getElementById('webdavAutoDays');
                if (sel) sel.value = String(d);
            }
            syncDaysPicker();
            return s;
        }).catch(() => null);
    }

    /* 读取弹窗里的当前输入 */
    function readForm() {
        const get = (id) => { const el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; };
        const ss = document.getElementById('webdavSelfSigned');
        return {
            baseUrl: get('webdavUrl'),
            dir: get('webdavDir'),
            username: get('webdavUser'),
            password: document.getElementById('webdavPwd') ? String(document.getElementById('webdavPwd').value || '') : '',
            /* 输入框留空 → 空串 → 原生按日期命名；填了自定义名则用之 */
            filename: get('webdavFile'),
            allowSelfSigned: !!(ss && ss.checked)
        };
    }

    function toggleActions() {
        const cfg = loadCfg();
        const box = document.getElementById('webdavActions');
        if (box) box.style.display = (cfg && cfg.baseUrl) ? 'flex' : 'none';
    }

    async function onTest() {
        const cfg = readForm();
        const err = validate(cfg);
        const tip = document.getElementById('webdavTip');
        if (err) {
            /* 校验不通过时也要落状态，否则设置页那一行仍是上一次的旧文案 */
            setStatus('error', err);
            if (tip) tip.textContent = '❌ ' + err;
            UI.showToast('❌ ' + err, true);
            return;
        }
        if (tip) tip.textContent = '正在测试连接…';
        const r = await testConnection(cfg);
        if (r.ok) {
            /* 原生侧在子目录不存在时会自动建目录，这里要说清楚，
             * 否则用户会以为测试只是「读」而没有实际改动云端 */
            const msg = r.dirCreated ? '✅ 连接成功（已自动创建目录）' : '✅ 连接成功';
            if (tip) tip.textContent = msg;
            UI.showToast('✅ ' + (r.dirCreated ? '连接成功，目录已创建' : '连接成功'));
            return;
        }
        if (tip) tip.textContent = '❌ ' + (r.reason || '连接失败');
    }

    function onSave() {
        const cfg = readForm();
        const err = validate(cfg);
        if (err) {
            setStatus('error', err);
            const tip = document.getElementById('webdavTip');
            if (tip) tip.textContent = '❌ ' + err;
            UI.showToast('❌ ' + err, true);
            return;
        }
        saveCfg(cfg);
        toggleActions();
        /* 配置变了（地址/账号/目录），原生闹钟用的那份缓存参数也得跟着换，
         * 否则用户改了服务器密码，后台闹钟还在用旧密码上传、必然 401 */
        syncNativeSchedule();
        const tip = document.getElementById('webdavTip');
        if (tip) tip.textContent = '✅ 配置已保存';
        UI.showToast('✅ 已保存 WebDAV 配置');
    }

    async function onUpload() {
        const cfg = readForm();
        const err = validate(cfg);
        if (err) { UI.showToast('❌ ' + err, true); return; }
        saveCfg(cfg);
        const ok = await uploadNow(cfg);
        const tip = document.getElementById('webdavTip');
        if (tip) tip.textContent = ok ? '✅ 上传成功' : ('❌ ' + (lastError || '上传失败'));
    }

    async function onDownload() {
        const cfg = readForm();
        const err = validate(cfg);
        if (err) { UI.showToast('❌ ' + err, true); return; }
        saveCfg(cfg);
        const ok = await downloadNow(cfg);
        const tip = document.getElementById('webdavTip');
        if (tip) tip.textContent = ok ? '✅ 已从云端恢复' : ('❌ ' + (lastError || '恢复失败'));
        if (ok) UI.closeModal('webdavConfigModal');
    }

    App.webdav = {
        get supported() { return supported(); },
        get configured() { return !!loadCfg(); },
        get status() { return status; },
        get lastError() { return lastError; },
        get lastSyncAt() { return lastSyncAt; },
        get statusText() { return statusText(); },

        loadCfg: loadCfg,
        saveCfg: saveCfg,
        testConnection: testConnection,
        uploadNow: uploadNow,
        downloadNow: downloadNow,
        refreshStatus: refreshStatus,

        openConfig: openConfig,
        onTest: onTest,
        onSave: onSave,
        onUpload: onUpload,
        onDownload: onDownload,

        /* 自动上传 */
        notifyPunch: notifyPunch,
        autoUploadOnLaunch: autoUploadOnLaunch,
        autoTipText: autoTipText,
        refreshAutoTip: refreshAutoTip,
        syncDaysPicker: syncDaysPicker,
        adoptNativeState: adoptNativeState,
        adoptNativeSyncTime: adoptNativeSyncTime,
        loadSyncState: loadSyncState,
        saveSyncState: saveSyncState,
        syncNativeSchedule: syncNativeSchedule,
        loadNativeStatus: loadNativeStatus,
        get autoUploadEnabled() { return autoEnabled(); },
        get lastAutoUploadAt() { return lastAutoAt(); },
        get autoUploadDays() { return autoDays(); },
        get nativeStatus() { return nativeStatus; },
        setAutoEnabled: setAutoEnabled,
        setAutoDays: setAutoDays
    };
})();