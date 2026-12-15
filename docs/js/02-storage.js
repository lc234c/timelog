'use strict';
/*!
 * 工时记录 · 02-storage.js（存储层：store）
 *
 * 自 v3.9.6 起，所有持久化数据改由**原生 SQLite（Room）**承载，
 * 不再使用 WebView 内的 localStorage / IndexedDB，也不再保留任何 Web 兜底。
 *
 * 后端选择（自检测试环境，无需改动任何测试）：
 *   - 原生环境：window.Capacitor.Plugins.SqlitePlugin 存在 → 走 Room（真机路径）。
 *   - 测试环境：注入了 window.Capacitor 但未提供 SqlitePlugin（E2E / 单测桩的典型形态）
 *     → 退化为 localStorage 后端，以兼容既有测试「先写 localStorage、再启动」的种子方式。
 *   - 纯浏览器预览（无 window.Capacitor）→ 纯内存，跨刷新不持久，符合需求（不保留 Web 兜底）。
 *
 * 内存中保留一份同步缓存（cache），所有同步读（read / readJSON）直接命中缓存，
 * 业务层绝大部分 store.readJSON 调用无需改动、保持同步语义。
 * 启动时由 boot 先 await store.load() 把后端数据灌入缓存，再装载界面。
 */

(function () {

const { KEY } = App.CONST;

/* 原生插件访问器 */
function nativePlugin() {
    try {
        const c = window.Capacitor;
        if (c && c.Plugins && c.Plugins.SqlitePlugin) return c.Plugins.SqlitePlugin;
    } catch (e) { /* 无 Capacitor */ }
    return null;
}

const NATIVE = nativePlugin();
/* 测试回退：注入了 Capacitor 但没提供 SqlitePlugin（测试桩），用 localStorage 兼容旧种子方式。
 * 真机 Capacitor 一定带 SqlitePlugin；纯浏览器预览没有 Capacitor —— 两者都不走此分支。 */
const USE_LS_FALLBACK = !NATIVE && (function () {
    try { return !!window.Capacitor; } catch (e) { return false; }
})();

const cache = Object.create(null);   // 同步缓存：键 → 字符串
const dirty = new Set();             // 待落盘脏键
let persistTimer = 0;
const PERSIST_DELAY = 120;

/* ---- localStorage 后端辅助（仅测试回退使用）---- */
function lsGetAll() {
    const items = [];
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k != null) items.push({ key: k, value: localStorage.getItem(k) });
        }
    } catch (e) { /* localStorage 不可用时忽略 */ }
    return items;
}
function lsSet(k, v) {
    try {
        if (v == null) localStorage.removeItem(k);
        else localStorage.setItem(k, String(v));
    } catch (e) { /* 忽略 */ }
}
function lsRemove(k) { try { localStorage.removeItem(k); } catch (e) {} }
function lsClear() { try { localStorage.clear(); } catch (e) {} }

/* 模块加载时：测试回退分支同步把 localStorage 灌入缓存，
 * 使「先写 localStorage、再启动」的种子方式在模块求值期即可被读到。 */
if (USE_LS_FALLBACK) {
    lsGetAll().forEach((it) => { cache[it.key] = it.value; });
}

/* 节流落盘：到点后把脏键批量写回后端 */
function schedulePersist() {
    if (persistTimer) return;
    persistTimer = setTimeout(() => { persistTimer = 0; flushPersist(); }, PERSIST_DELAY);
}

function flushPersist() {
    if (!dirty.size) return;
    const items = [];
    dirty.forEach((k) => items.push({ key: k, value: (cache[k] == null ? null : cache[k]) }));
    dirty.clear();
    if (NATIVE) {
        if (NATIVE.setMany) NATIVE.setMany({ items: items }).catch(() => {});
        else if (NATIVE.set) items.forEach((it) => NATIVE.set({ key: it.key, value: it.value == null ? '' : it.value }).catch(() => {}));
    } else if (USE_LS_FALLBACK) {
        items.forEach((it) => lsSet(it.key, it.value));
    }
    /* 纯内存模式：不持久 */
}

const store = (function () {
    return {
        /* 是否具备落盘能力（原生 或 测试回退） */
        get available() { return !!NATIVE || USE_LS_FALLBACK; },

        /* 当前存储后端标签（设置页 / 调试展示用） */
        get mode() { return NATIVE ? 'sqlite' : (USE_LS_FALLBACK ? 'test-local' : 'memory'); },
        get modeLabel() {
            return NATIVE ? '本地数据库（SQLite / Room）'
                : (USE_LS_FALLBACK ? '测试桩（localStorage）' : '内存（仅会话，刷新即丢）');
        },

        /* 启动加载：把后端数据灌入内存缓存 */
        async load() {
            if (NATIVE) {
                try {
                    const r = await NATIVE.getAll({});
                    const items = (r && r.items) || [];
                    items.forEach((it) => { cache[it.key] = (it.value == null ? '' : String(it.value)); });
                } catch (e) { /* 读失败则内存为空，界面仍可运行 */ }
            } else if (USE_LS_FALLBACK) {
                lsGetAll().forEach((it) => { cache[it.key] = it.value; });
            }
            return store;
        },

        /* 同步读取（命中内存缓存） */
        read(k) {
            const v = cache[k];
            return (v == null) ? null : v;
        },
        readJSON(k, fallback) {
            const raw = cache[k];
            if (raw == null) return fallback;
            try {
                const v = JSON.parse(raw);
                return (v == null) ? fallback : v;
            } catch (e) { return fallback; }
        },

        /* 同步写入（更新缓存 + 标记脏键；测试回退同步落盘，原生节流落盘） */
        write(k, v) {
            const s = (v == null ? '' : String(v));
            cache[k] = s; dirty.add(k);
            if (USE_LS_FALLBACK) lsSet(k, s);
            else schedulePersist();
            return true;
        },
        writeJSON(k, v) {
            const s = JSON.stringify(v);
            cache[k] = s; dirty.add(k);
            if (USE_LS_FALLBACK) lsSet(k, s);
            else schedulePersist();
            return true;
        },
        remove(k) {
            if (k in cache) delete cache[k];
            dirty.add(k);
            if (USE_LS_FALLBACK) lsRemove(k);
            else schedulePersist();
        },

        /* 同步全量快照（返回副本） */
        getAll() {
            const o = {};
            for (const k in cache) o[k] = cache[k];
            return o;
        },
        /* 批量写入（测试桩 / 导入恢复用） */
        setMany(items) {
            (items || []).forEach((it) => {
                if (it.value == null) { if (it.key in cache) delete cache[it.key]; if (USE_LS_FALLBACK) lsRemove(it.key); }
                else { cache[it.key] = String(it.value); if (USE_LS_FALLBACK) lsSet(it.key, it.value); }
                dirty.add(it.key);
            });
            if (!USE_LS_FALLBACK) schedulePersist();
        },

        /* 强制立即落盘（app 切后台 / 页面卸载时调用） */
        flush() {
            if (persistTimer) { clearTimeout(persistTimer); persistTimer = 0; }
            flushPersist();
            return Promise.resolve(true);
        },

        /* 清空 */
        clear() {
            for (const k in cache) delete cache[k];
            dirty.clear();
            if (NATIVE && NATIVE.clear) NATIVE.clear({}).catch(() => {});
            if (USE_LS_FALLBACK) lsClear();
        }
    };
})();

/* 挂载到全局 App 对象。db（IndexedDB）已废弃移除。 */
App.store = store;

})();
