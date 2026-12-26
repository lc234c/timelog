'use strict';
/*!
 * 工时记录 · 08-ui.js（UI组件 + 设置 + 导入导出 + 文件同步）
 */
(function () {

const { util, store, db, state: S, data: D, CONST } = App;
const { KEY, BACKUP_THRESHOLD, DAY } = CONST;
/* 班次元信息（图标/颜色/名称）：由 10-schedule.js 挂载到 App.schedule.SHIFT_META，
   用函数式惰性读取，避免受 10-schedule.js 加载顺序影响（调用处：SCH_META() 与 SCH_META[c]）。 */
function SCH_META() { return App.schedule && App.schedule.SHIFT_META; }

/* ============================================================
 * 1. Toast
 * ========================================================== */
const elsToast = { toast: null };

function showToast(msg, isError) {
    let t = elsToast.toast;
    if (!t) {
        // 优先复用 HTML 预置的 #appToast，避免产生重复节点
        t = document.getElementById('appToast');
        if (!t) {
            t = document.createElement('div');
            t.id = 'appToast';
            t.className = 'app-toast';
            (util.$('.app') || document.body).appendChild(t);
        }
        elsToast.toast = t;
    }
    t.textContent = msg;
    t.className = 'app-toast show' + (isError ? ' err' : '');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => { t.className = 'app-toast'; }, 2400);
}

/* ============================================================
 * 2. 弹窗
 * ========================================================== */
function openModal(id) { const m = document.getElementById(id); if (m) m.classList.add('show'); }
function closeModal(id) { const m = document.getElementById(id); if (m) m.classList.remove('show'); }

function closeConfirmModal() { closeModal('confirmModal'); pendingDelete = null; pendingRecordDel = null; }

/* ============================================================
 * 3. 删除确认（通用）
 * ========================================================== */
let pendingDelete = null;
let pendingRecordDel = null;

function confirmDeleteRecord(kind, id) {
    if (!id) return;
    const label = kind === 'ot' ? '该条加班记录' : '该条请假记录';
    const msgEl = document.getElementById('confirmMsg');
    if (msgEl) msgEl.textContent = '确定删除「' + label + '」吗？删除后不可恢复。';
    pendingRecordDel = { kind: kind, id: id };
    openModal('confirmModal');
}

function doConfirmedDelete() {
    const p = pendingDelete;
    if (p) {
        App.calendar.executePunchDelete(p);
    }
    const pr = pendingRecordDel;
    if (pr) {
        if (pr.kind === 'ot') D.deleteOvertime(pr.id);
        else if (pr.kind === 'leave') D.deleteLeave(pr.id);
        else if (pr.kind === 'salaryChangeLog') App.salaryUI.deleteSalaryChangeLog(pr.id);
    }
    pendingDelete = null;
    pendingRecordDel = null;
    closeConfirmModal();
    if (p || pr) showToast('删除成功');
}

/* ============================================================
 * 4. 设置面板（全页形式）
 * ========================================================== */
let settingsPrevTab = 'tabPunch';

function openSettings() {
    // 记录当前活动 Tab
    var activeTab = document.querySelector('.tabbar-item.active');
    if (activeTab) settingsPrevTab = activeTab.getAttribute('data-tab');
    // 隐藏 Tab 容器和底部导航
    var tabContainer = document.querySelector('.tab-container');
    var tabbar = document.getElementById('tabbar');
    if (tabContainer) tabContainer.style.display = 'none';
    if (tabbar) tabbar.style.display = 'none';
    // 显示设置页
    var page = document.getElementById('settingsPage');
    if (page) page.style.display = '';
    refreshCalDefaultSwitch();
    refreshLeaveCountSwitch();
    refreshDataStatus();
    /* WebDAV 状态行随每次进入设置页刷新（12-webdav.js 在运行时才被调用，顺序无影响） */
    if (App.webdav && App.webdav.refreshStatus) App.webdav.refreshStatus();
    if (window.__syncBackEnabled) window.__syncBackEnabled();
}

function closeSettings() {
    // 隐藏设置页
    var page = document.getElementById('settingsPage');
    if (page) page.style.display = 'none';
    // 恢复 Tab 容器和底部导航
    var tabContainer = document.querySelector('.tab-container');
    var tabbar = document.getElementById('tabbar');
    if (tabContainer) tabContainer.style.display = '';
    if (tabbar) tabbar.style.display = '';
    if (window.__syncBackEnabled) window.__syncBackEnabled();
}
// 显式挂到 window，供系统返回键（__doSystemBack，位于 11-native.js 的 IIFE 中）稳定调用，
// 避免被压缩器重命名后跨 IIFE 引用失效。
window.closeSettings = closeSettings;
const closeAbout = () => closeModal('aboutModal');
const closeMakeupModal = () => closeModal('makeupModal');
const closeShiftSettings = () => closeModal('shiftSettingsModal');
const closeCopyFallback = () => closeModal('copyFallbackModal');

function refreshCalDefaultSwitch() {
    const sw = document.getElementById('calDefaultSwitch');
    if (!sw) return;
    sw.classList.toggle('on', !!S.calExpanded);
    sw.setAttribute('aria-checked', S.calExpanded ? 'true' : 'false');
}

function toggleCalDefault() {
    App.calendar.setCalView(!S.calExpanded, true);
    refreshCalDefaultSwitch();
    showToast(S.calExpanded ? '✅ 月历已展开为月视图' : '✅ 月历已折叠为周视图');
}

/* ---- 请假是否计入打卡天数 ----
 * 这个开关改的是统计口径，会连带影响月/周平均工时和打卡进度。
 * 所以除了存盘，还必须 bump version 让统计缓存失效、
 * invalidate 相关渲染，否则界面上的天数不会跟着变。 */
function refreshLeaveCountSwitch() {
    const sw = document.getElementById('leaveCountSwitch');
    if (!sw) return;
    sw.classList.toggle('on', !!S.leaveCountAsPunch);
    sw.setAttribute('aria-checked', S.leaveCountAsPunch ? 'true' : 'false');
    /* 旁边那行提示必须同步刷新 —— 否则它会一直显示旧文案，
     * 用户看到「整天请假算 1 个出勤日」却发现天数没变，
     * 反而更确信功能坏了。
     * 顺便把「本月有多少天是假」也报出来，让用户能自查数据是否真的读到了。 */
    const tip = document.getElementById('leaveCountTip');
    if (tip) {
        let leaveDays = 0;
        try {
            const st = D.monthStats();
            leaveDays = (st && st.leaveDays) || 0;
        } catch (e) { leaveDays = 0; }
        /* 与统计页「含请假」行同一口径：计入的天数直接报数字。
         * 开关【开】→ 计入 N 天假；开关【关】→ 计入 0 天假。
         * 切一下这串数字必须 0 ↔ N 变化，一眼就能确认开关有没有真的生效。 */
        tip.textContent = S.leaveCountAsPunch
            ? (leaveDays > 0 ? ('已计入 ' + leaveDays + ' 天假') : '计入 0 天假')
            : (leaveDays > 0 ? (leaveDays + ' 天假未计入') : '计入 0 天假');
    }
}
function toggleLeaveCount() {
    S.leaveCountAsPunch = !S.leaveCountAsPunch;
    App.store.write(App.CONST.KEY.leaveCountAsPunch, S.leaveCountAsPunch ? '1' : '0');
    /* bump version 让所有基于 cached() 的统计重算。
     * 缓存键里也编进了口径（statsCacheKey），双保险。 */
    S.version++;
    refreshLeaveCountSwitch();
    App.invalidate('tabStats', 'chart', 'stats', 'history', 'calendar');
    showToast(S.leaveCountAsPunch
        ? '✅ 整天请假将计入打卡天数'
        : '✅ 打卡天数只统计实际打卡的天');
}

function openShiftSettings() {
    const fill = (prefix, periods) => {
        for (let i = 0; i < 2; i++) {
            const p = periods[i] || { start: '00:00', end: '00:00' };
            const s = document.getElementById(prefix + 'Start' + (i + 1));
            const e = document.getElementById(prefix + 'End' + (i + 1));
            if (s) s.value = p.start;
            if (e) e.value = p.end;
        }
    };
    fill('day', App.shifts.day.periods);
    fill('night', App.shifts.night.periods);
    const err = document.getElementById('shiftSettingsErr');
    if (err) err.style.display = 'none';
    openModal('shiftSettingsModal');
}

function readShiftPeriods(prefix) {
    const ps = [];
    for (let i = 0; i < 2; i++) {
        const s = util.$('#' + prefix + 'Start' + (i + 1)), e = util.$('#' + prefix + 'End' + (i + 1));
        const sv = s ? s.value : '', ev = e ? e.value : '';
        if (!util.isValidHM(sv) || !util.isValidHM(ev)) {
            return { ok: false, msg: '请完整填写起止时间（HH:MM）' };
        }
        ps.push({ start: sv, end: ev });
    }
    return { ok: true, periods: ps };
}

function applyShiftSettings() {
    const day = readShiftPeriods('day'), night = readShiftPeriods('night');
    const errEl = document.getElementById('shiftSettingsErr');
    const fail = (msg) => { if (errEl) { errEl.textContent = msg; errEl.style.display = 'block'; } };
    if (!day.ok) { fail('白班：' + day.msg); return; }
    if (!night.ok) { fail('夜班：' + night.msg); return; }
    CONST.SHIFT_TYPES.forEach((t) => {
        const ps = t === 'day' ? day.periods : night.periods;
        App.shifts[t].periods = ps;
        App.shifts[t].text = D.buildShiftText(ps);
    });
    D.saveShiftSchedules();
    closeShiftSettings();
    App.invalidate('selected', 'stats', 'history', 'chart');
    showToast('✅ 班别时间段已更新');
}

function resetShiftSettingsAction() {
    if (!confirm('确定恢复白/夜班时间段为系统默认吗？')) return;
    D.resetShiftSchedules();
    D.saveShiftSchedules();
    closeShiftSettings();
    App.invalidate('selected', 'stats', 'history', 'chart');
    showToast('已恢复默认班别时间段');
}

/* ============================================================
 * 排班周期规则配置 UI
 * ========================================================== */
let schDirty = false;          // 弹窗内是否有未保存改动
let schSnapshot = null;         // 打开弹窗时的快照，取消时恢复

function openScheduleSettings() {
    schDirty = false;
    // 保存快照，取消时恢复
    schSnapshot = JSON.parse(JSON.stringify(S.schedule));
    renderScheduleTemplates();
    renderScheduleCycle();
    renderScheduleRangeMode();
    renderSchedulePreview();
    // 基准日
    const baseEl = document.getElementById('scheduleBaseDate');
    if (baseEl) baseEl.value = S.schedule.baseDate || util.toDateKey(new Date());
    // 自定义范围日期
    const rsEl = document.getElementById('scheduleRangeStart');
    const reEl = document.getElementById('scheduleRangeEnd');
    if (rsEl) rsEl.value = S.schedule.rangeStart || S.schedule.baseDate || '';
    if (reEl) reEl.value = S.schedule.rangeEnd || '';
    // 启用开关
    const sw = document.getElementById('scheduleEnableSwitch');
    if (sw) sw.classList.toggle('on', !!S.schedule.enabled);
    refreshScheduleStatusTag();
    bindScheduleBaseDate();
    bindScheduleRangeInputs();
    // 一次性绑定弹窗内固定按钮（多次开关不重复绑）
    if (!openScheduleSettings._bound) {
        openScheduleSettings._bound = true;
        const $ = (id) => document.getElementById(id);
        const addBtn = $('scheduleAddDay');
        if (addBtn) addBtn.addEventListener('click', () => {
            App.schedule.cycleAddDay();
            renderScheduleCycle();
            renderSchedulePreview();
            refreshScheduleStatusTag();
            schDirty = true;
        });
        const saveBtn = $('scheduleConfirm');
        if (saveBtn) saveBtn.addEventListener('click', applyScheduleSettings);
        const closeBtn = $('scheduleClose');
        if (closeBtn) closeBtn.addEventListener('click', closeScheduleSettings);
        const cancelBtn = $('scheduleCancel');
        if (cancelBtn) cancelBtn.addEventListener('click', closeScheduleSettings);
        const resetBtn = $('scheduleReset');
        if (resetBtn) resetBtn.addEventListener('click', resetScheduleSettings);
        // 注意：scheduleEnableSwitch 的 click 绑定由 09-app.js bindEvents() 统一处理，
        // 此处不再重复绑定，避免双回调互相抵消。
        // 范围模式选择
        const rangeBox = $('scheduleRangeMode');
        if (rangeBox) {
            rangeBox.addEventListener('click', (e) => {
                const opt = e.target.closest && e.target.closest('.schedule-range-opt');
                if (!opt) return;
                S.schedule.rangeMode = opt.dataset.range;
                renderScheduleRangeMode();
                renderSchedulePreview();
                schDirty = true;
            });
        }
    }
    openModal('scheduleModal');
}

function closeScheduleSettings() {
    // 如果有未保存的改动，恢复快照
    if (schDirty && schSnapshot) {
        S.schedule = schSnapshot;
        App.invalidate('calendar', 'selected', 'scheduleBanner');
    }
    schSnapshot = null;
    schDirty = false;
    closeModal('scheduleModal');
}

/* 启用开关切换 */
function toggleScheduleEnable() {
    S.schedule.enabled = !S.schedule.enabled;
    const sw = document.getElementById('scheduleEnableSwitch');
    if (sw) sw.classList.toggle('on', S.schedule.enabled);
    refreshScheduleStatusTag();
    renderSchedulePreview();
    App.invalidate('calendar', 'scheduleBanner');
    schDirty = true;
}

/* ① 渲染预设模板列表 */
function renderScheduleTemplates() {
    const box = document.getElementById('scheduleTemplates');
    if (!box) return;
    const tpls = App.schedule.getTemplates();
    box.textContent = '';
    const frag = document.createDocumentFragment();
    tpls.forEach((t) => {
        const item = document.createElement('div');
        item.className = 'schedule-tpl';
        item.dataset.id = t.id;
        item.innerHTML =
            '<div class="schedule-tpl-left">' +
                '<div class="schedule-tpl-name">' + util.esc(t.name) + '</div>' +
                '<div class="schedule-tpl-desc">' + util.esc(t.desc) + '</div>' +
            '</div>' +
            '<div class="schedule-tpl-cycle">' +
                t.cycle.slice(0, 14).map((c) => '<span class="tpl-chip tpl-' + c + '">' + ((SCH_META()[c] || {}).icon || '') + '</span>').join('') +
                (t.cycle.length > 14 ? '<span class="tpl-chip tpl-more">…</span>' : '') +
            '</div>' +
            '<button class="schedule-tpl-load" type="button">载入</button>';
        frag.appendChild(item);
    });
    box.appendChild(frag);
    // 事件委托：载入模板
    box.onclick = (e) => {
        const btn = e.target.closest && e.target.closest('.schedule-tpl-load');
        if (!btn) return;
        const item = btn.closest('.schedule-tpl');
        const tpl = App.schedule.getTemplates().find((x) => x.id === item.dataset.id);
        if (!tpl) return;
        // 用当前序列长度对齐：直接替换周期
        S.schedule.cycle = tpl.cycle.slice();
        // 基准日设为今天（让模板立即生效从今天开始）
        const today = util.toDateKey(new Date());
        const baseEl = document.getElementById('scheduleBaseDate');
        if (baseEl && !util.isValidDateKey(baseEl.value)) baseEl.value = today;
        renderScheduleCycle();
        renderSchedulePreview();
        refreshScheduleStatusTag();
        schDirty = true;
        showToast('已载入模板：' + tpl.name);
    };
}

/* ② 渲染周期序列卡片 */
function renderScheduleCycle() {
    const box = document.getElementById('scheduleCycleCards');
    if (!box) return;
    const cycle = S.schedule.cycle;
    box.textContent = '';
    const frag = document.createDocumentFragment();
    cycle.forEach((c, i) => {
        const meta = SCH_META()[c] || SCH_META().day;
        const card = document.createElement('div');
        card.className = 'sch-card sch-' + c;
        card.dataset.idx = i;
        card.innerHTML =
            '<button class="sch-card-del" type="button" title="删除该天" aria-label="删除该天">🗑️</button>' +
            '<div class="sch-card-icon">' + meta.icon + '</div>' +
            '<div class="sch-card-name">' + util.esc(meta.name) + '</div>' +
            '<div class="sch-card-day">第' + (i + 1) + '天</div>';
        frag.appendChild(card);
    });
    box.appendChild(frag);
    // 更新周期长度
    const lenEl = document.getElementById('cycleLen');
    if (lenEl) lenEl.textContent = cycle.length;

    // 卡片点击 → 循环切换班次；删除按钮 → 删除
    box.onclick = (e) => {
        const del = e.target.closest && e.target.closest('.sch-card-del');
        if (del) {
            const card = del.closest('.sch-card');
            const i = +card.dataset.idx;
            if (S.schedule.cycle.length <= 1) { showToast('周期至少保留 1 天', true); return; }
            App.schedule.cycleRemoveDay(i);
            renderScheduleCycle();
            renderSchedulePreview();
            refreshScheduleStatusTag();
            schDirty = true;
            return;
        }
        const card = e.target.closest && e.target.closest('.sch-card');
        if (!card) return;
        const i = +card.dataset.idx;
        App.schedule.cycleRotateDay(i);
        renderScheduleCycle();
        renderSchedulePreview();
        refreshScheduleStatusTag();
        schDirty = true;
    };
}

/* ③ 排班预览（根据生效范围调整天数） */
function renderSchedulePreview() {
    const box = document.getElementById('schedulePreview');
    if (!box) return;
    if (!S.schedule.enabled) {
        box.innerHTML = '<div class="schedule-preview-empty">启用排班后，此处将呈现连续排班结果</div>';
        return;
    }
    const baseStr = (document.getElementById('scheduleBaseDate') || {}).value;
    const baseDate = util.parseDateKey(baseStr) || util.parseDateKey(S.schedule.baseDate) || new Date();
    // 根据范围模式决定预览天数
    const mode = S.schedule.rangeMode || 'infinite';
    let previewCount;
    if (mode === 'infinite') previewCount = 7;
    else if (mode === '1w') previewCount = 7;
    else if (mode === '2w') previewCount = 14;
    else if (mode === '4w') previewCount = 28;
    else if (mode === 'custom') {
        const bounds = App.schedule.getRangeBounds();
        if (bounds) {
            const diff = Math.round((util.startOfDay(bounds.end).getTime() - util.startOfDay(bounds.start).getTime()) / DAY);
            previewCount = Math.min(Math.max(diff + 1, 7), 31);  // 最多预览31天
        } else previewCount = 7;
    } else previewCount = 7;
    const days = App.schedule.previewDays(baseDate, previewCount);
    const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
    box.textContent = '';
    const frag = document.createDocumentFragment();
    days.forEach((d) => {
        const meta = SCH_META()[d.shift] || SCH_META().day;
        const cell = document.createElement('div');
        cell.className = 'sch-prev-cell sch-' + (d.shift || 'rest');
        if (!d.inRange) cell.classList.add('sch-prev-out');
        cell.innerHTML =
            '<div class="sch-prev-date">' + (d.day.getMonth() + 1) + '/' + d.day.getDate() + '</div>' +
            '<div class="sch-prev-week">周' + WEEK[d.weekday] + '</div>' +
            '<div class="sch-prev-icon">' + (d.shift ? meta.icon : '⏸') + '</div>' +
            '<div class="sch-prev-name">' + (d.shift ? util.esc(meta.name) : '范围外') + '</div>';
        frag.appendChild(cell);
    });
    box.appendChild(frag);
}

/* 渲染范围模式选择器 */
function renderScheduleRangeMode() {
    const box = document.getElementById('scheduleRangeMode');
    if (!box) return;
    const opts = box.querySelectorAll('.schedule-range-opt');
    const mode = S.schedule.rangeMode || 'infinite';
    opts.forEach((opt) => opt.classList.toggle('selected', opt.dataset.range === mode));
    const customBox = document.getElementById('scheduleRangeCustom');
    if (customBox) customBox.style.display = mode === 'custom' ? 'flex' : 'none';
}

/* 绑定自定义范围日期输入 */
function bindScheduleRangeInputs() {
    const rsEl = document.getElementById('scheduleRangeStart');
    const reEl = document.getElementById('scheduleRangeEnd');
    if (rsEl && !rsEl._bound) {
        rsEl._bound = true;
        rsEl.addEventListener('change', () => {
            if (util.isValidDateKey(rsEl.value)) {
                S.schedule.rangeStart = rsEl.value;
                renderSchedulePreview();
                schDirty = true;
            }
        });
    }
    if (reEl && !reEl._bound) {
        reEl._bound = true;
        reEl.addEventListener('change', () => {
            if (util.isValidDateKey(reEl.value)) {
                S.schedule.rangeEnd = reEl.value;
                renderSchedulePreview();
                schDirty = true;
            }
        });
    }
}

/* 基准日变化 → 重算预览 */
function bindScheduleBaseDate() {
    const el = document.getElementById('scheduleBaseDate');
    if (!el || el._bound) return;
    el._bound = true;
    el.addEventListener('change', () => {
        if (!util.isValidDateKey(el.value)) return;
        S.schedule.baseDate = el.value;
        renderSchedulePreview();
        schDirty = true;
    });
}

/* 刷新设置入口右侧状态标签 */
function refreshScheduleStatusTag() {
    const tag = document.getElementById('scheduleStatusTag');
    if (!tag) return;
    if (S.schedule.enabled) {
        const len = S.schedule.cycle.length;
        const mode = S.schedule.rangeMode || 'infinite';
        const modeLabel = mode === 'infinite' ? '永久' :
            mode === '1w' ? '一周' : mode === '2w' ? '两周' : mode === '4w' ? '四周' :
            mode === 'custom' ? '自定义' : '';
        tag.textContent = '已启用 · ' + len + '天周期' + (modeLabel && modeLabel !== '永久' ? ' · ' + modeLabel : '');
        tag.classList.add('on');
    } else {
        tag.textContent = '未启用';
        tag.classList.remove('on');
    }
}

/* 保存 */
function applyScheduleSettings() {
    if (!S.schedule.cycle.length) { showToast('周期不能为空', true); return; }
    // 读取自定义范围日期
    if (S.schedule.rangeMode === 'custom') {
        const rsEl = document.getElementById('scheduleRangeStart');
        const reEl = document.getElementById('scheduleRangeEnd');
        const rs = rsEl ? rsEl.value : '';
        const re = reEl ? reEl.value : '';
        if (!util.isValidDateKey(rs) || !util.isValidDateKey(re)) {
            showToast('请选择自定义范围的起止日期', true); return;
        }
        if (rs > re) { showToast('起始日期不能晚于结束日期', true); return; }
        S.schedule.rangeStart = rs;
        S.schedule.rangeEnd = re;
    }
    App.schedule.saveSchedule();
    schDirty = false;
    schSnapshot = null;
    closeScheduleSettings();
    App.invalidate('calendar', 'selected', 'stats', 'scheduleBanner');
    showToast(S.schedule.enabled ? '✅ 排班规则已保存并启用' : '排班规则已保存（未启用）');
}

function resetScheduleSettings() {
    if (!confirm('确定恢复为默认「做六休一」排班吗？')) return;
    const def = App.schedule.defaultSchedule();
    S.schedule.cycle = def.cycle.slice();
    S.schedule.enabled = false;
    S.schedule.baseDate = util.toDateKey(new Date());
    S.schedule.rangeMode = 'infinite';
    S.schedule.rangeStart = '';
    S.schedule.rangeEnd = '';
    App.schedule.saveSchedule();
    renderScheduleCycle();
    renderScheduleRangeMode();
    renderSchedulePreview();
    refreshScheduleStatusTag();
    const sw = document.getElementById('scheduleEnableSwitch');
    if (sw) sw.classList.remove('on');
    const baseEl = document.getElementById('scheduleBaseDate');
    if (baseEl) baseEl.value = S.schedule.baseDate;
    schDirty = true;
    showToast('已恢复默认排班');
}

function promptTargetHours() {
    const raw = prompt('设置每日达标线（小时，' + CONST.TARGET_MIN + '~' + CONST.TARGET_MAX + '）\n当前值：' + S.targetHours + 'h', String(S.targetHours));
    if (raw === null) return;
    const nv = parseFloat(raw);
    if (isNaN(nv) || nv <= 0) { showToast('❌ 输入无效，已保持 ' + S.targetHours + 'h', true); return; }
    D.saveTargetHours(nv);
    App.stats.updateChartLegend();
    App.invalidate('chart');
    showToast('达标线已设为 ' + S.targetHours + 'h');
}

/* ============================================================
 * 5. 关于 / 更新日志
 * ========================================================== */
const FALLBACK_CHANGELOG = [
    {
        version: '4.0.2', date: '2026-12-26', tag: '修复', items: [
            '修复「今天记加班后不实时显示、点另一天再回来才出现」：新增统一刷新入口 invalidateOvertime()，加班新增/编辑/删除/批量登记及导入时同步刷新日历加班角标与选中日加班卡片',
            '加班相关渲染集合收敛到一处，避免各入口漏刷 calendar / selected / otReminder'
        ]
    },
    {
        version: '4.0.1', date: '2026-12-26', tag: '优化', items: [
            '前端渲染性能优化：刷新调度兜底 48ms→16ms、去重重复 invalidate、日历按格 diff 复用 DOM、图表空数据早退、历史列表限流 200 条并提示'
        ]
    },
    {
        version: '4.0.0', date: '2026-11-02', tag: '版本', items: [
            '版本号升级至 4.0.0（里程碑大版本）'
        ]
    },
    {
        version: '3.9.11', date: '2026-11-02', tag: '修复', items: [
            '真正修复云端备份文件名不带日期：根因在原生 WebDavPlugin——sanitizeName 的兜底默认名（worktime-backup.json）让「空文件名→按日期命名」判断失效',
            '改为上传前先用原始文件名判空，空才走 defaultWebDavName() 生成 工时记录备份_YYYYMMDD_HHmm.json；手动上传与后台自动上传均生效'
        ]
    },
    {
        version: '3.9.10', date: '2026-11-02', tag: '修复', items: [
            '（部分修复）前端上传默认文件名改为空串，但原生侧未配合，云端仍落到 worktime-backup.json，已被 3.9.11 彻底修复'
        ]
    },
    {
        version: '3.9.9', date: '2026-11-02', tag: '修复', items: [
            '修复云端恢复只认带日期文件名、导致旧的无日期备份（工时记录备份.json）被过滤掉、找不到/取错最新版的问题',
            '列举云端目录时同时取服务器修改时间，恢复按真实时间排序取最新，不再依赖文件名是否带日期',
            '恢复新增「自选」弹窗：默认选中最新一份，也可手动选择任意历史备份'
        ]
    },
    {
        version: '3.9.8', date: '2026-11-02', tag: '功能', items: [
            '云端（WebDAV）备份文件名按日期自动命名：每次上传生成 工时记录备份_YYYYMMDD_HHmm.json，与本地备份一致，云端累积历史',
            '恢复时自动取云端最新一份（新增 listFiles 列举目录能力，按文件名排序取最大）',
            '设置页「备份文件名」改为自动命名说明，不再需要手动填写固定名'
        ]
    },
    {
        version: '3.9.7', date: '2026-11-01', tag: '重构', items: [
            '原生层 100% Kotlin 化：最后一个 Java 文件 WebDavPlugin 已迁移为 Kotlin 并删除 Java 版，工程内零 .java 残留',
            '构建链保持 Kotlin 1.9.22 + kapt + jvmTarget 17；插件契约（方法名 / JSObject 字段 / UploadResult 字段）完全不变，前端零改动'
        ]
    },
    {
        version: '3.9.6', date: '2026-11-01', tag: '重构', items: [
            '存储架构重构：所有持久化数据改由原生 SQLite（Room）承载，移除 WebView 内的 localStorage + IndexedDB 双存储',
            '单一真相源，不再有「两种存储时序不一致导致数据被覆盖/复活」的隐患（v3.9.3/3.9.4 的真机问题根源已彻底消除）',
            '启动改为先 await 原生存储灌入内存缓存，再装载界面；切后台/卸载时强制落盘，保证数据不丢',
            '生产环境不再保留任何 Web 兜底 —— 非原生环境（桌面浏览器）数据仅存内存、刷新即丢，符合预期'
        ]
    },
    {
        version: '3.9.5', date: '2026-10-28', tag: '修复', items: [
            '统计页「含请假」改为跟随开关：开关打开显示整天请假天数，关闭显示 0 天',
            '「含请假」与打卡天数、平均工时、打卡进度共用同一套口径，切开关时四个数字一起变',
            '设置页开关旁的提示改为直接报计入天数（「已计入 3 天假」/「3 天假未计入」），切一下必须 0↔N 变化',
            '月历「假」角标明确与开关无关：开关关掉后假还是假，角标一个都不少（角标是事实，开关是算法）',
            '修复 App 内「关于」页仍显示 3.9.3：APP_VERSION 常量上一版漏改，更新日志加了新条目但版本号没跟着走'
        ]
    },
    {
        version: '3.9.4', date: '2026-10-28', tag: '修复', items: [
            '打卡页月历：当天有整天请假时，右上角显示「假」字角标（与加班的「+」、打卡次数数字互不重叠）',
            '角标判据与统计口径完全一致（同一个整天请假判定），不会出现「标了假却不计天数」',
            '修复「请假计入打卡天数」在真机上切换后毫无变化的根因：新登记的假会被旧数据覆盖而凭空消失',
            '原因：请假写入 localStorage 是同步的、写入 IndexedDB 延迟 200ms，App 在这个窗口被系统回收时，重启后旧的 IndexedDB 数据会把新数据整个盖掉',
            '现在以本地存储为准、IndexedDB 仅作兜底备份，同时区分「键不存在」与「键存在但为空」，用户主动清空后不会被旧数据复活',
            '修复界面不刷新的隐患：渲染调度此前只依赖 requestAnimationFrame，Android WebView 暂停该帧时所有后续刷新都会被卡住，改为双保险调度',
            '统计缓存键加入统计口径维度，开关切换必然重算，不再依赖「碰巧 bump 了版本号」',
            '统计页新增「含请假」一行，跟随开关显示计入的假：开关打开显示整天请假天数，关闭显示 0 天',
            '「含请假」与打卡天数、平均工时、打卡进度共用同一套口径，切开关时四个数字一起变，不会再自相矛盾',
            '设置页开关旁同步显示当前计入天数（如「已计入 3 天假」/「3 天假未计入」），切一下必须 0↔N 变化',
            '月历「假」角标与开关无关：开关关掉后假还是假，角标一个都不少（角标是事实，开关是算法）',
            '统计页「本月」口径与首页月历统一，不再各算各的月份'
        ]
    },
    {
        version: '3.9.3', date: '2026-10-26', tag: '修复', items: [
            '修复「请假计入打卡天数看起来没生效」：统计页月份与首页月历此前各走各的，首页翻到 9 月、统计页还停在 10 月，加了请假也看不到变化',
            '现在统计页月份统一跟随首页月历显示的月份，翻月后打卡天数、平均工时、请假与加班列表全部同步',
            '统计页自己翻月时，首页月历与选中日也跟着走，不再出现「标题写 10 月、数字却是 9 月」',
            '兼容历史数据里 2026/10/07 这类日期写法，此前整条请假被判非法而被漏计',
            '统一打卡天数与打卡进度的判据：当天有打卡记录就算出勤（此前只打了一次卡会被漏掉）',
            '三条数据恢复路径（启动加载 / IndexedDB 恢复 / 备份导入）现在用同一套归一逻辑，不再出现同一份数据两种统计结果',
            '修复打卡页加班管控看不到「已超额」：未设专案额度时提示卡会跳过专案那一行，导致超额提示永远不显示（工资页正常，两处口径不一致）',
            '修复登记跨天请假时起止日期填反会报错失败，现在自动交换为正确顺序',
            '本版提供可直接安装的安卓安装包（debug），也可解压源码包用 Android Studio 自行编译'
        ]
    },
    {
        version: '3.9.2', date: '2026-10-25', tag: '新增', items: [
            '首页月历选中某天，除加班外也显示当天的请假 / 调休记录，逻辑与加班完全一致',
            '点击请假记录行即可进入编辑，日期、类型、时长都正确回填',
            '统计页请假记录移除删除按钮、不可点行，改为纯展示，动手一律回首页',
            '跨天请假在月历上任意一天都能看到，并标出完整的起止日期',
            '请假记录增删改后首页列表即时刷新'
        ]
    },
    {
        version: '3.9.1', date: '2026-10-25', tag: '修复', items: [
            '首页「选中日加班」去掉行内的红色 ✕：删除按钮移到编辑弹窗里，打卡页不再在最显眼处放破坏性操作',
            '修复一个被忽略的静默 bug：App 实际加载的 app.min.css 停留在旧版本，v3.8.8 之后的样式改动全部没生效',
            '顺带恢复了「加班管控剩余时数栏加宽」，此前一直挤在 46px 里，「已超额 3.5h」显示不开',
            'CSS 压缩纳入构建流程，同步脚本新增陈旧检测，杜绝「改了样式但忘了压缩」'
        ]
    },
    {
        version: '3.9.0', date: '2026-10-25', tag: '新增', items: [
            '首页月历选中某天后，下方直接显示当天的加班记录，不用再翻到统计页去找',
            '首页加班记录支持点行编辑、点 ✕ 删除，就地完成增删改',
            '统计页加班记录移除删除按钮，改为纯展示，避免两个入口容易误删',
            '加班记录增删改后首页列表即时刷新，不会出现改了没反应'
        ]
    },
    {
        version: '3.8.9', date: '2026-10-24', tag: '修复', items: [
            '修复「专案时数」输入框在 App 里不显示：静态资源未同步到原生 assets 目录，现已加入同步脚本并锁定校验',
            '「已产生加班总时数」不再四舍五入：19.75h 原样显示，不再变成 19.8h',
            '打卡页与工资页的加班总时数统一用同一套精度规则，不再一处两位一处一位',
            '新增静态资源同步脚本与一致性校验，避免网页版改对了 App 里却还是旧的'
        ]
    },
    {
        version: '3.8.8', date: '2026-10-24', tag: '新增', items: [
            '月加班时数管控新增「专案时数」第三档额度：与第一批、第二批阶梯累进，用尽后即为超额',
            '打卡页与工资页的剩余时数不再四舍五入到整数：剩 12.5h 就显示 12.5h，最多两位小数',
            '超额时显示具体超出量（如「已超额 3.5h」），不再只有一句「已超额」',
            '未设置专案额度时，打卡页不显示专案行，避免多出一条无意义的空进度条'
        ]
    },
    {
        version: '3.8.7', date: '2026-10-19', tag: '改进', items: [
            '整天请假计入「打卡天数」：请一天假那天算作出勤日，但不产生工时，平均工时会如实反映缺勤',
            '按小时登记的请假不受影响，仍按原有打卡记录统计，避免同一天被重复计数',
            '「打卡进度」与「打卡天数」统一为同一口径，不再出现两个数字互相矛盾',
            '设置页新增「请假计入打卡天数」开关，默认开启，可随时切回旧口径'
        ]
    },
    {
        version: '3.8.6', date: '2026-10-19', tag: '修复', items: [
            '修复「上次同步时间」重启后丢失：手动上传 / 从云端恢复成功后立刻落盘，重开 App 仍显示',
            '启动时用原生闹钟的上传记录校准同步时间，避免后台已备份却显示旧时间',
            '云备份状态行不再退回「已配置，尚未同步」，与云端实际状态保持一致'
        ]
    },
    {
        version: '3.8.5', date: '2026-10-12', tag: '改进', items: [
            '申请「持久化存储」：本地数据落进持久桶，不被系统按存储配额静默清理',
            '设置页「数据存储」一行显示保护状态，已受系统保护会明确标出',
            'WebDAV 弹窗改为以原生闹钟状态为准：即使某次同步失败，界面也不会显示错的间隔天数',
            'WebDAV 弹窗打开时自动校正开关与天数，避免「看着开着、实际没注册闹钟」'
        ]
    },
    {
        version: '3.8.4', date: '2026-10-12', tag: '新增', items: [
            '自动上传间隔改为「天」：可选 1 / 2 / 3 / 5 / 7 / 15 / 30 天，默认 1 天',
            '新增真正的后台定时上传：原生闹钟唤醒后直接上传，关掉 App 一周也会自动备份',
            '后台定时用系统级闹钟，不依赖 App 进程存活；设备重启 / 应用更新后自动恢复',
            '打卡、上传、保存配置后都会刷新原生缓存，保证闹钟传的是最新数据',
            '仍保留「打开 App / 打卡时检查间隔」作为兜底，闹钟被系统延迟时也不会漏备份',
            '关闭自动上传会同时取消原生闹钟并清空缓存，不会再有后台动作'
        ]
    },
    {
        version: '3.8.3', date: '2026-10-11', tag: '新增', items: [
            '新增「自动上传到云端」：距上次同步超过 6 小时即自动上传，打卡时检查',
            '打开 App 时兜底：云端还没同步过就先自动传一次，避免首次使用漏备份',
            '默认开启，可在 WebDAV 设置里关闭；开关与同步时间独立存储，不会被「保存配置」覆盖',
            '同步时间戳落盘持久化，重开 App 不会把计时重置；手动上传不会重置自动计时',
            '上传失败也会记时间，避免网络不通时反复重试耗流量',
            '弹窗内显示下次同步时间（如「约 6 小时后同步」），心里有数'
        ]
    },
    {
        version: '3.8.2', date: '2026-10-11', tag: '修复', items: [
            '修复首次配置 WebDAV 时「测试连接」必然报「路径不存在」：子目录在云端还没创建时，原先只做 PROPFIND 直接判失败',
            '而点「立即上传」又能自动建目录，两者自相矛盾，让用户以为配置错误。现改为测试时若目录不存在则自动创建后复测',
            '创建成功时明确提示「连接成功（已自动创建目录）」，如实告知云端发生了改动',
            '路径不存在且无法创建时，错误文案补充排查建议（坚果云地址须含 /dav/，也可把子目录留空再试）'
        ]
    },
    {
        version: '3.8.1', date: '2026-10-11', tag: '修复', items: [
            '修复 WebDAV 云端备份入口在真机上不显示的问题：之前检测不到原生插件时会直接隐藏该行，导致无法判断是插件未注册还是配置有误',
            '改为入口始终可见，并把具体原因写进状态栏（如「插件未注册：请重新编译安装 APK」），异常状态标红',
            '移除「本地文件自动同步」：该功能依赖浏览器 File System Access API，仅桌面版 Chrome/Edge 可用，在 App 内本就无法使用',
            '连带清理相关死代码：文件句柄存取（IndexedDB handles 表读写函数）、启动时的文件恢复尝试、存储层setHandle/getHandle/dropHandle 接口',
            '说明：IndexedDB 中的空 handles 表保留未删，避免升级时触发数据库版本变更导致启动异常'
        ]
    },
    {
        version: '3.8.0', date: '2026-10-11', tag: '新增', items: [
            '新增 WebDAV 云端备份：可把打卡 / 加班 / 请假 / 工资配置 / 工资条 / 排班等全部数据备份到自己的云盘',
            '支持坚果云、Nextcloud 等任意标准 WebDAV 服务，配置项含服务器地址、子目录、用户名、密码（应用密码）、备份文件名',
            '设置页「数据管理 → ☁️ WebDAV 云端备份」进入，可测试连接、立即上传、立即从云端恢复',
            '新增 WebDavPlugin 原生插件（PROPFIND / MKCOL / PUT / GET + Basic Auth），子目录不存在时自动递归创建',
            '上传内容与「保存备份到本机」完全同一份载荷，恢复沿用既有的校验与二次确认流程',
            '安全兜底：云端文件为空 / 解析失败 / 无有效打卡记录时一律拒绝恢复，绝不用空数据覆盖本机记录',
            '修复恢复确认框点「取消」后仍显示「已从云端恢复」的误导提示',
            'WebDAV 依赖非标准动词与 Authorization 头，浏览器同源策略会拦截，故仅在 App 内可用，网页版自动隐藏入口',
            '本阶段不含自动上传与冲突检测；若你跑通后需要，可在此基础上补充'
        ]
    },
    {
        version: '3.7.7', date: '2026-10-08', tag: '修复', items: [
            '修复真机上「选完加班类型没有自动填时长」：Android WebView 中 select 改变值时并不稳定派发 change 事件，导致 onchange 回调根本不执行',
            '根因：原实现完全依赖 change 事件。桌面浏览器始终派发该事件，而部分 Android WebView 只派发 click（甚至什么都不派发），因此真机联动完全失效',
            '改为「值驱动」而非「事件驱动」：换日期 / 换类型时按控件实际值比对，值变了就刷新时长与类型，不再依赖事件是否派发',
            '三重保障：change / input / click / blur 多事件同时绑定 + 弹窗内 200ms 轻量轮询兜底 + 提交前按当前类型再校正一次',
            '批量加班同步改为值驱动，进入批量模式时重置为当前类型的默认时长',
            '轮询会在弹窗关闭时自动停止，不产生后台空转耗电',
            '手动改过时长后仍不会被联动覆盖；编辑已有记录时保持原值不变'
        ]
    },
    {
        version: '3.7.6', date: '2026-10-07', tag: '修复', items: [
            '修复加班登记弹窗「默认时长不生效」：打卡页「➕ 加班」按钮此前把 click 事件对象误当作已存在的记录传入弹窗，导致弹窗被误判为编辑态',
            '被误判为编辑态的后果：标题错误显示为「编辑加班记录」、时长被填成无效值、类型与时长的联动刷新被整体跳过（表现为「实际体验未生效」）',
            '弹窗入口改为显式传入「新增」态，并对传入对象增加合法性校验，杜绝类似调用污染',
            '手动改过加班时长后，再切换日期或类型不再覆盖已填的时长（此前会把刚输入的值冲掉）',
            '批量加班同步支持时长联动：进入批量模式按当前类型填充，切类型时时长跟着切换（G1 2 小时 / G2·G3 10 小时）'
        ]
    },
    {
        version: '3.7.5', date: '2026-10-07', tag: '优化', items: [
            '加班登记弹窗默认时长按加班类型区分：G1 平时默认 2 小时，G2 周休日与 G3 节假日默认 10 小时',
            '新增登记时切换日期或加班类型，默认时长会同步刷新（编辑已有记录时保持原值，不覆盖已填数据）'
        ]
    },
    {
        version: '3.7.4', date: '2026-10-07', tag: '修复', items: [
            '修复夜班等「跨零点」排班时段内打卡仍误弹「当前时间不在排班时段内」的提示',
            '根因：时段命中判断原为纯字符串区间比较（start<=end），跨零点时段（如 19:30-00:30、08:00-00:00）永远判为不在时段内',
            '现正确识别跨零点时段：晚间段（>=start）或次日凌晨段（<=end）命中任一即算在时段内；白班等普通时段逻辑不变'
        ]
    },
    {
        version: '3.7.3', date: '2026-10-07', tag: '优化', items: [
            '工资页「月加班时数管控」卡片整体调小：内边距、字号、进度条与行间距全面收紧，更省纵向空间',
            '卡片位置调整到「月工资明细」下方：展开月工资明细时，管控卡片会被顶到下方（不再固定在明细上方）'
        ]
    },
    {
        version: '3.7.2', date: '2026-10-07', tag: '优化', items: [
            '移除加班管控「第三批」及其全部显示：额度改为第一批 / 第二批两档阶梯累进（第一批用完自动转第二批，两批总额用尽即超额）',
            '工资页管控看板、打卡页管控提示、管控设置弹窗均同步为两批，不再显示第三批输入框与行',
            '修复加班 / 请假记录删除可能失效的问题：删除匹配改为宽松比较，兼容从备份或 CSV 导入的记录（其 id 可能为字符串），避免「点了删除没反应」'
        ]
    },
    {
        version: '3.7.1', date: '2026-10-07', tag: '新增', items: [
            '打卡页新增「当月加班时数管控提示」：复用工资页阶梯模型，在打卡页顶部展示当前显示月份的加班总额度占用情况',
            '提示卡呈现当月已产生加班总工时，以及第一批 / 第二批的「上限 / 已用 / 剩余」与状态（正常绿、已用尽橙、已超额红）',
            '未设置管控额度时给出引导提示；切换月份、加班记录增删改、切回打卡页时实时刷新'
        ]
    },
    {
        version: '3.6.11', date: '2026-10-07', tag: '修复', items: [
            '优化「月加班时数管控」三批额度模型：由相互独立阈值改为阶梯累进式——当月加班总工时先占第一批，超出自动转入第二批，再超出转入第三批',
            '看板每批展示「上限 / 已用 / 剩余」，中间批用尽后显示「已用尽（橙）」并自动衔接下一批；三批总额度用尽才显示「已超额（红）」',
            '解决原模型下「第一批用完、第二批不继续用」的问题'
        ]
    },
    {
        version: '3.6.10', date: '2026-10-07', tag: '新增', items: [
            '工资页新增「月加班时数管控」看板：展示当月已产生加班总工时，以及第一批 / 第二批 / 第三批三档额度上限与各自实时剩余工时、超额状态',
            '看板支持「管控设置」弹窗，可独立输入三批上限（支持 0），保存后仅对当前月份生效；各批次独立配置，无大小先后顺序限制',
            '当月实际加班工时变化或切换月份时，看板实时重新计算三批剩余工时与各自超额状态',
            '管控设置按月份持久化存储于本地，重新打开应用或切换月份后当前月份配置数据不丢失；并已纳入全量备份 / 导入'
        ]
    },
    {
        version: '3.6.9', date: '2026-09-19', tag: '新增', items: [
            '新增 CSV 数据交换：打卡记录 / 加班记录 / 工资条 三类数据均可单独导出与导入 CSV（Excel 可直接打开，带 UTF-8 BOM 防中文乱码）',
            'CSV 导入采用「按日期/月份合并」策略，不会整体覆盖现有数据，同日期/同月份自动覆盖，更安全的增量导入',
            '原生层同步支持 CSV：保存/分享/读取均识别 .csv（MediaStore MIME 设为 text/csv，文档选择器加入 text/csv 类型）',
            '设置页「数据管理」整合优化：划分为「全量备份（JSON）/ CSV 单模块导入导出 / 兼容导入（旧备份）/ 清空」四个清晰子区块，新增「CSV 数据交换」入口弹窗'
        ]
    },
    {
        version: '3.6.8', date: '2026-09-18', tag: '修复', items: [
            '明确并校验：工资条页为纯手动记账，与工资页数据完全独立、互不影响（工资页不写入工资条，工资条不参与工资页计算）',
            '修复工资条「历史累计」口径：原只加 Σ月实发 + Σ年终奖，漏加各月补贴/奖金，与单年「年工资 = Σ月实发 + 年终奖 + Σ月补贴」口径不一致，已补齐',
            '重申 3.6.7 修复内容：补贴按月固定金额计，不再按自然月天数放大；收入合计严格等于底薪+加班费+夜班补贴+各补贴项之和（如截图场景 6079.01 → 5734.10，实发 5551.42 → 5206.51）',
            '注意：本次截图中的错误数值来自旧代码构建的 APK，请务必用本包重新 assembleRelease 出包并安装后再核对'
        ]
    },
    {
        version: '3.6.7', date: '2026-09-18', tag: '修复', items: [
            '【重要】修复工资计算错误：补贴（技术津贴/奖金等）原按「自然月天数 ÷ 计薪天数」缩放，导致当月工资补贴被虚高（如 31 天月放大约 38%），「收入合计」与各补贴项之和对不上、当月实发工资偏高',
            '补贴现改为「按月固定金额」，不再随自然月天数变化；2 月(28天)与 9 月(30天)补贴一致，收入合计严格等于底薪+加班费+夜班补贴+各补贴项之和',
            '当月工资、记月工资明细、统计页相关金额同步修正；工资条页年工资=Σ月实发+年终奖+Σ月补贴 的计算口径保持不变且已校验一致'
        ]
    },
    {
        version: '3.6.6', date: '2026-09-18', tag: '修复', items: [
            '【重要】修复安卓「从文件导入」无反应：原生文档选择器用了已废弃的 startActivityForResult(int) 回调，导致选中文件后内容无法回传，表现为无任何提醒、也未导入数据；改为 Capacitor @ActivityCallback 标准模式',
            '【重要】备份功能补全全量数据：新增加班记录、请假记录、节假日，与原有打卡工时、工资配置、工资条、薪资方案、修改记录、排班、班别时段、目标工时一并导出',
            '导入功能同步恢复加班/请假/节假日，并在确认框与成功提示中列明各模块条数',
            '【重要】「清空所有数据」补全：现在会一并清空工资配置、工资条、薪资方案、修改记录、加班、请假、节假日、排班、班别时段、目标工时，并即时同步本地库',
            '已知问题闭环：粘贴导入（上版已修复）与文件导入现已一致可用，导入成功/失败均有明确提示'
        ]
    },
    {
        version: '3.6.0', date: '2026-09-16', tag: '重构', items: [
            '工资设置支持自选生效月份（下拉选择器），保存后仅对该月及之后生效',
            '按月独立快照存储与版本继承机制：优先读取该月专属配置，无则向上寻找最近版本',
            'calcSalary等函数改为按月份获取生效配置，统计页和加班明细同步适配',
            '工资卡片显示当前月份使用的方案来源（如「按2026年9月方案计算」）',
            '工资方案记录卡片展示生效月份与保存时间',
            '打包文件名改为「工时记录」'
        ]
    },
    {
        version: '3.5.1', date: '2026-09-16', tag: '优化', items: [
            '「记月工资明细」改为月工资明细列表，按月展示计算结果（底薪/加班/夜班/补贴/扣款/实发），与工资条页解耦',
            '「工资方案」改为修改记录日志，每次保存工资设置自动记录变更摘要与配置快照',
            '工资方案按钮移至设置页右侧，点击切换显示修改记录列表',
            '移除旧版按月方案管理与快捷按钮，改为更直观的变更日志形式'
        ]
    },
    {
        version: '3.5.0', date: '2026-09-16', tag: '新增', items: [
            '新增历史薪资方案库，支持多版本管理与安全删除',
            '社保/公积金年度调整快捷通道，一键创建1月/7月方案',
            '工资条页年工资计算方式更新：年工资=12个月工资+年终奖+补贴/奖金',
            '工资页新增「记月工资明细」入口，与「查看工资条」左右并排',
            '工资设置弹窗改为全页形式，带返回按钮，体验更统一',
            '修复打卡次数角标4次时与选中日期颜色冲突问题',
            '项目打包时自动排除图片文件，减小包体积'
        ]
    },
    {
        version: '3.0.0', date: '2026-09-14', tag: '优化', items: [
            '统计页加班记录每条记录后添加加班费显示',
            '设置窗口改为和工资条页面一样的全页形式，体验更统一',
            '工资卡片右上角设置按钮改名为「工资设置」',
            '工资卡片和展开明细合并，默认折叠明细，点击卡片展开',
            '工资页查看工资条按钮加大，更易点击'
        ]
    },
    {
        version: '2.5.4', date: '2026-09-13', tag: '修复', items: [
            '【重要】修复 KEY_PAYSLIP 未定义导致整个应用启动崩溃：工资条功能依赖该常量但从未声明，触发 ReferenceError 使 script.js 完全无法执行',
            '修复工资设置弹窗中扣款编辑器事件处理器被错误嵌套在添加补贴按钮回调内，导致扣款删除/添加按钮仅在先点击添加补贴后才生效',
            '移除引用不存在的 DOM 元素 chartLegend达标 的死代码',
            '修复切换到统计 Tab 时 ensureLeaveRange 覆盖请假表单日期输入的问题'
        ]
    },
    {
        version: '2.4.0', date: '2026-09-13', tag: '优化', items: [
            '修复 script.js 版本号硬编码错误（原 2.1.1 与 version.json 不一致），检查更新与设置页版本显示现已正确',
            '统一文件头版本标注与 APP_VERSION 常量，消除版本信息不一致隐患',
            'Service Worker SW_BUILD 同步升级，确保浏览器触发更新检查，用户可立即获取修复后的代码'
        ]
    },
    {
        version: '2.3.0', date: '2026-09-12', tag: '修复', items: [
            '修复部署新版本后界面仍是旧的、显示死数据：Service Worker 静态资源缓存策略改为网络优先',
            '新增设置→关于→清除缓存并刷新；状态区显示实际版本号',
            '工作日进度条扩展到本周/自定义范围，视觉强化为绿色独占一行'
        ]
    },
    {
        version: '2.2.0', date: '2026-09-02', tag: '新增', items: [
            '新增本地数据库（IndexedDB）：容量大幅提升，按日分条存储；清理 localStorage 后自动恢复记录',
            '新增本地文件自动同步：绑定文件后每次打卡自动写入，清缓存后可重新选文件找回（桌面版 Chrome/Edge）',
            '设置页新增数据状态区，显示备份时间与存储方式；备份提醒改为按新增 10 天记录触发'
        ]
    },
    {
        version: '2.1.1', date: '2026-09-02', tag: '修复', items: [
            '修复「下载备份文件」提示已开始下载、实际没有文件：iOS/PWA/内置浏览器不支持 <a download>，原逻辑却无条件报成功',
            '改为下载前探测环境能力，不可靠时直接弹出可复制的备份数据并说明原因，不再谎报成功',
            '修复 Service Worker 可能拦截 blob 下载请求；修复 iOS 上图表分享被拒绝（改同步生成图片）'
        ]
    },
    {
        version: '2.1.0', date: '2026-09-02', tag: '优化', items: [
            'script.js 全面重构：单一数据源 + 统一渲染调度，代码量减少约 35%',
            '修复：点击日历会产生「空打卡记录」，导致统计天数与日均被稀释',
            '修复：new Date("YYYY-MM-DD") 按 UTC 解析，东八区下自定义图表范围首尾各差一天',
            '修复：切换班别会在备份数据中留下空壳记录',
            '修复：夜班时「今日统计」仍显示白班步骤名（上午上班/下午下班）',
            '修复：初始化时图表切到本周但范围按钮仍高亮「本月」',
            '优化：日历改用事件委托，监听器数量从 200+ 降到 5 个',
            '优化：一次操作只重绘一次（原来同一次打卡会触发 5~6 次图表重绘）',
            '安全：记录列表与更新日志统一 HTML 转义，脏数据导入时自动清洗'
        ]
    }
];
let APP_VERSION = '4.0.2';
let CHANGELOG = FALLBACK_CHANGELOG;

function renderChangelog() {
    const box = document.getElementById('changelogList');
    if (!box) return;
    const TAG_CLS = { '新增': 'new', '优化': 'opt', '修复': 'fix', '发布': 'rel', '移除': 'opt', '文档': 'opt' };
    const frag = document.createDocumentFragment();
    CHANGELOG.forEach((log) => {
        const item = document.createElement('div');
        item.className = 'changelog-item';
        const tag = log.tag || log.type || '优化';
        const cls = 'tag-' + (TAG_CLS[tag] || 'opt');
        let html = '<div class="changelog-head"><span class="changelog-version">v' + util.esc(log.version) + '</span>' +
            '<span class="changelog-tag ' + cls + '">' + util.esc(tag) + '</span>' +
            '<span class="changelog-date">' + util.esc(log.date) + '</span></div><ul class="changelog-items">';
        (log.items || []).forEach((t) => {
            const text = typeof t === 'string' ? t : (t && t.text) || '';
            html += '<li>' + util.esc(text) + '</li>';
        });
        html += '</ul>';
        item.innerHTML = html;
        frag.appendChild(item);
    });
    box.textContent = '';
    box.appendChild(frag);
}

function openAbout() {
    const v = document.getElementById('aboutVersion');
    if (v) v.textContent = APP_VERSION;
    renderChangelog();
    openModal('aboutModal');
}

function loadAboutData() {
    if (typeof fetch !== 'function') { renderChangelog(); return; }
    const getJSON = (url) => fetch(url, { cache: 'no-cache' })
        .then((r) => (r && r.ok ? r.json() : Promise.reject(new Error(url))));
    Promise.all([
        getJSON('version.json').then((j) => { if (j && j.version) APP_VERSION = String(j.version); }).catch(() => {}),
        getJSON('changelog.json').then((j) => { if (j && Array.isArray(j) && j.length) CHANGELOG = j; }).catch(() => {})
    ]).then(renderChangelog);
}

function checkForUpdates() {
    const btn = document.getElementById('checkUpdateBtn');
    const done = (msg) => {
        showToast(msg);
        if (btn) { btn.disabled = false; btn.textContent = '检查更新'; }
    };
    if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
    if (typeof fetch !== 'function') { done('⚠️ 当前环境不支持检查更新'); return; }
    fetch('version.json', { cache: 'no-cache' })
        .then((r) => (r && r.ok ? r.json() : Promise.reject(new Error('bad response'))))
        .then((j) => {
            if (!j || !j.version) { done('⚠️ 无法读取版本信息'); return; }
            const remote = String(j.version).replace(/^v/, ''), cur = String(APP_VERSION).replace(/^v/, '');
            if (cur === remote) done('✅ 当前已是最新版本 v' + cur);
            else done('🆕 发现新版本 v' + remote + '（当前 v' + cur + '），请前往更新');
        })
        .catch(() => done('⚠️ 检查更新失败（可能以 file:// 打开，建议用 http server）'));
}

function clearCacheAndReload() {
    if (!confirm('将清除本站缓存并重新加载，用于解决「更新后界面仍是旧版」的问题。\n\n打卡数据不会受影响。是否继续？')) return;
    const done = () => {
        try { location.replace(location.pathname + '?t=' + Date.now()); }
        catch (e) { try { location.reload(); } catch (e2) {} }
    };
    let pending = 0;
    try {
        if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
            pending = 1;
            navigator.serviceWorker.getRegistrations().then((regs) => {
                Promise.all((regs || []).map((r) => {
                    try { r.postMessage('clearCache'); } catch (e) {}
                    return r.unregister().catch(() => false);
                })).then(done, done);
            }).catch(done);
        }
    } catch (e) {}
    if (!pending) {
        try {
            if (window.caches && window.caches.keys) {
                window.caches.keys().then((keys) =>
                    Promise.all(keys.map((k) => window.caches.delete(k)))
                ).then(done, done);
                return;
            }
        } catch (e) {}
        done();
    }
}

/* ============================================================
 * 6. 下载环境检测
 * ========================================================== */
const dlEnv = (function () {
    let isIOS = false, isStandalone = false, isInApp = false, supportsAttr = false;
    try {
        const ua = navigator.userAgent || '';
        const isIPadOS = navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
        isIOS = /iPad|iPhone|iPod/.test(ua) || isIPadOS;
        isStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
            window.navigator.standalone === true;
        isInApp = /MicroMessenger|Weibo|QQ\/|Alipay|baiduboxapp|DingTalk/i.test(ua);
        supportsAttr = 'download' in document.createElement('a');
    } catch (e) { supportsAttr = false; }
    return {
        isIOS: isIOS, isStandalone: isStandalone, isInApp: isInApp, supportsAttr: supportsAttr,
        reliable: supportsAttr && !isIOS && !isInApp
    };
})();

function triggerDownload(filename, blob) {
    if (!dlEnv.reliable) return 'unsupported';
    try {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename; a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            try { document.body.removeChild(a); } catch (e) {}
            try { URL.revokeObjectURL(url); } catch (e) {}
        }, 30000);
        return 'ok';
    } catch (e) {
        return 'fail';
    }
}

/* ============================================================
 * 7. 备份 / 导入 / 清空
 * ========================================================== */
const buildBackupJSON = () => JSON.stringify({
    version: APP_VERSION,
    exportedAt: new Date().toISOString(),
    data: S.data,
    salaryConfig: S.salaryConfig,
    payslipData: S.payslipData,
    salarySchemes: S.salarySchemes,
    salaryChangeLog: S.salaryChangeLog,
    otData: S.otData,
    leaveData: S.leaveData,
    holidayDates: Array.from(S.holidayDates || []),
    schedule: S.schedule,
    shiftSchedules: App.shifts ? {
        day: App.shifts.day,
        night: App.shifts.night
    } : null,
    targetHours: S.targetHours,
    otControl: S.otControl
});
function buildBackupFileName() {
    const t = new Date();
    return '工时记录备份_' + t.getFullYear() + util.pad2(t.getMonth() + 1) + util.pad2(t.getDate()) +
        '_' + util.pad2(t.getHours()) + util.pad2(t.getMinutes()) + '.json';
}

function showCopyFallback(text, tip) {
    closeSettings();
    const ta = document.getElementById('copyFallbackText');
    if (!ta) { showToast('❌ 无法展示备份数据，请刷新后重试', true); return; }
    ta.value = text;
    let el = document.getElementById('copyFallbackTip');
    if (!el && ta.parentNode) {
        el = document.createElement('div');
        el.id = 'copyFallbackTip';
        ta.parentNode.insertBefore(el, ta);
    }
    if (el) {
        if (tip) {
            el.textContent = tip;
            el.style.cssText = 'font-size:12px;line-height:1.6;color:#8a6d00;background:#fff8e1;' +
                'border:1px solid #ffe082;border-radius:8px;padding:9px 11px;margin:0 0 10px;';
            el.style.display = 'block';
        } else {
            el.style.display = 'none';
        }
    }
    openModal('copyFallbackModal');
    try { ta.focus(); ta.select(); } catch (e) {}
}

function markBackedUp() {
    store.write(KEY.backupAt, String(Date.now()));
    store.write(KEY.backupCount, String(Object.keys(S.data).length));
    refreshDataStatus();
}

function downloadBackup() {
    const text = buildBackupJSON();
    // 原生安卓：写入「下载」目录（比 WebView 内的 <a download> 可靠得多）
    if (window.NativeBridge && NativeBridge.available()) {
        NativeBridge.saveBackup(buildBackupFileName(), text).then(function (r) {
            if (r.ok) {
                closeSettings();
                markBackedUp();
                showToast('✅ 已保存到「下载」目录：' + (r.filename || ''));
            } else {
                showCopyFallback(text, '原生保存到本地失败（' + (r.reason || '') + '），请复制下方数据自行保存。');
                showToast('⚠️ 保存到本地失败，已转为手动复制', true);
            }
        });
        return;
    }
    const result = triggerDownload(buildBackupFileName(), new Blob([text], { type: 'application/json' }));
    if (result === 'ok') {
        closeSettings();
        markBackedUp();
        showToast('✅ 备份文件已开始下载');
        return;
    }
    if (result === 'fail') {
        showCopyFallback(text, '下载失败，请复制下方数据自行保存。');
        showToast('❌ 下载失败，已转为手动复制', true);
        return;
    }
    const why = dlEnv.isInApp ? '当前在 App 内置浏览器中' : '当前环境（iOS/PWA）不支持直接下载文件';
    showCopyFallback(text, why + '，请全选复制下方数据，粘贴到备忘录或文件中保存。' +
        '也可在 Safari / Chrome 中打开本页后重试下载。');
    markBackedUp();
    showToast('⚠️ 无法直接下载，已生成备份数据', true);
}

/* 原生安卓：通过系统分享面板分享备份文件（微信/邮件/云盘等） */
function shareBackup() {
    const text = buildBackupJSON();
    if (window.NativeBridge && NativeBridge.available()) {
        NativeBridge.shareBackup(buildBackupFileName(), text).then(function (r) {
            if (r.ok) {
                markBackedUp();
                showToast('📤 已唤起系统分享，可选择保存到云盘或发送给他人');
            } else {
                showToast('❌ 分享失败：' + (r.reason || ''), true);
            }
        });
        return;
    }
    // 非原生环境降级为复制
    copyData();
    showToast('当前环境不支持系统分享，已复制备份数据到剪贴板');
}

function copyData() {
    const text = buildBackupJSON();
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text)
            .then(() => { closeSettings(); markBackedUp(); showToast('📋 备份数据已复制到剪贴板'); })
            .catch(() => showCopyFallback(text, '自动复制被浏览器拦截，请手动全选复制。'));
    } else {
        showCopyFallback(text, '当前环境不支持自动复制，请手动全选复制。');
    }
}

/* 容错解析备份 JSON：去除首尾空白与 UTF-8 BOM（部分编辑器/微信/Excel 导出会带 BOM），
   给出明确错误，避免笼统的“文件不是合法 JSON”。 */
function safeParseImport(text) {
    if (typeof text !== 'string') throw new Error('内容不是文本');
    var cleaned = text.replace(/^﻿/, '').trim();
    if (!cleaned) throw new Error('内容为空');
    try {
        return JSON.parse(cleaned);
    } catch (e) {
        throw new Error('JSON 解析失败（可能含 BOM/编码问题，或不是 JSON 内容）');
    }
}

/* 返回 {ok:true, count} 表示确实写入了；{ok:false, reason} 表示被拒（格式错 / 无有效记录 / 用户取消）。
 * WebDAV 恢复链路依赖这个返回值来判定成功与否——否则用户在 confirm 里点「取消」，
 * 界面仍会显示「已从云端恢复」，属于误导性成功提示。 */
function applyImportData(obj) {
    if (!obj || typeof obj !== 'object') {
        showToast('❌ 备份格式不正确', true);
        return { ok: false, reason: '备份格式不正确' };
    }
    // 兼容新旧格式：新格式含 {version,data,salaryConfig,...}，旧格式为纯 data 对象
    var data, salaryConfig, payslipData, salarySchemes, salaryChangeLog, otData, leaveData, holidayDates, schedule, shiftSchedules, targetHours, otControl;
    // 兼容：完整备份（含 data 字段）直接用 data；否则把整个对象当作 data 映射
    if (obj.data && typeof obj.data === 'object') {
        data = obj.data;
        salaryConfig = obj.salaryConfig;
        payslipData = obj.payslipData;
        salarySchemes = obj.salarySchemes;
        salaryChangeLog = obj.salaryChangeLog;
        otData = obj.otData;
        leaveData = obj.leaveData;
        holidayDates = obj.holidayDates;
        schedule = obj.schedule;
        shiftSchedules = obj.shiftSchedules;
        targetHours = obj.targetHours;
        otControl = obj.otControl;
    } else {
        data = obj;
    }
    const clean = D.normalizeData(data);
    const count = Object.keys(clean).length;
    if (!count) {
        const msg = '未识别到可导入的打卡记录（备份版本：' + (obj.version || '未知') + '）';
        showToast('❌ ' + msg, true);
        return { ok: false, reason: msg };
    }
    var extraInfo = '';
    if (salaryConfig) extraInfo += ' + 工资配置';
    if (payslipData) extraInfo += ' + 工资条';
    if (salarySchemes) extraInfo += ' + 薪资方案';
    if (salaryChangeLog) extraInfo += ' + 修改记录';
    if (otData && Array.isArray(otData) && otData.length) extraInfo += ' + 加班' + otData.length + '条';
    if (leaveData && Array.isArray(leaveData) && leaveData.length) extraInfo += ' + 请假' + leaveData.length + '条';
    if (holidayDates && Array.isArray(holidayDates) && holidayDates.length) extraInfo += ' + 节假日' + holidayDates.length + '天';
    if (schedule) extraInfo += ' + 排班';
    if (shiftSchedules) extraInfo += ' + 班别时段';
    if (otControl && typeof otControl === 'object' && Object.keys(otControl).length) extraInfo += ' + 加班管控';
    if (!confirm('导入将覆盖当前数据（共 ' + count + ' 条记录' + extraInfo + '），确定继续吗？')) {
        return { ok: false, reason: '用户取消了恢复', cancelled: true };
    }
    try {
        D.replaceAllData(clean);
        if (salaryConfig) { S.salaryConfig = salaryConfig; D.saveSalaryConfig(); }
        if (payslipData) { S.payslipData = payslipData; D.savePayslipData(); }
        if (salarySchemes) { S.salarySchemes = salarySchemes; D.saveSalarySchemes(); }
        if (salaryChangeLog) { S.salaryChangeLog = salaryChangeLog; D.saveSalaryChangeLog(); }
        if (otData && Array.isArray(otData)) {
            S.otData = otData.map(function (o) {
                var r = D.normalizeOT(o);
                if (r && r.id == null) r.id = util.nextRecordId();
                return r;
            }).filter(Boolean);
            D.saveOT();
        }
        if (leaveData && Array.isArray(leaveData)) {
            /* 统一用 normalizeLeaveList：不丢数据（脏记录保留而非静默删除），
             * 且与启动加载 / IDB 恢复两条路径口径一致。 */
            S.leaveData = D.normalizeLeaveList(leaveData).map(function (l) {
                if (l && l.id == null) l.id = util.nextRecordId();
                return l;
            }).filter(Boolean);
            D.saveLeave();
        }
        if (holidayDates && Array.isArray(holidayDates)) {
            S.holidayDates = new Set(holidayDates.filter(function (d) { return util.isValidDateKey(d); }));
            D.saveHolidayDates();
        }
        if (schedule) { S.schedule = schedule; App.schedule.saveSchedule(); }
        if (shiftSchedules) {
            if (shiftSchedules.day) App.shifts.day = shiftSchedules.day;
            if (shiftSchedules.night) App.shifts.night = shiftSchedules.night;
            D.saveShiftSchedules();
        }
        if (targetHours) { D.saveTargetHours(targetHours); }
        if (otControl && typeof otControl === 'object') { S.otControl = otControl; D.saveOTControl(); }
        S.selected = util.today();
        S.view.y = S.selected.getFullYear();
        S.view.m = S.selected.getMonth();
        const rec = D.currentRecord();
        S.shiftType = rec ? D.normalizeShiftType(rec.shiftType) : S.shiftType;
        App.invalidate('otList', 'otSummary', 'leaveList', 'salary', 'dataStatus');
        App.invalidateOvertime();
        App.calendar.commit();
        closeSettings();
        showToast('✅ 已导入 ' + count + ' 条记录' + extraInfo);
        return { ok: true, count: count, extraInfo: extraInfo };
    } catch (e) {
        console.error('[import] 导入处理异常', e);
        const msg = '导入处理失败：' + (e && e.message ? e.message : e);
        showToast('❌ ' + msg, true);
        return { ok: false, reason: msg };
    }
}

function openImportFromFile() {
    // 原生安卓：调用系统文档选择器（比 WebView 的 <input type=file> 更稳定、可跨应用读取）
    if (window.NativeBridge && NativeBridge.available()) {
        NativeBridge.pickBackup().then(function (r) {
            if (r.ok) {
                if (!r.content || !r.content.trim()) { showToast('❌ 读取文件为空', true); return; }
                try { applyImportData(safeParseImport(r.content)); }
                catch (e) { showToast('❌ 导入失败：' + (e && e.message ? e.message : e), true); }
            } else if (!r.cancelled) {
                showToast('❌ 导入失败：' + (r.reason || ''), true);
            }
        });
        return;
    }
    closeSettings();
    const inp = document.getElementById('importFileInput');
    if (!inp) { openImportModal(); return; }
    inp.value = '';
    if (!inp._bound) {
        inp._bound = true;
        inp.addEventListener('change', () => {
            const f = inp.files && inp.files[0];
            if (!f) return;
            const reader = new FileReader();
            reader.onload = (ev) => {
                const text = ev.target && ev.target.result;
                if (!text) { showToast('❌ 读取文件为空', true); return; }
                try { applyImportData(safeParseImport(text)); }
                catch (e) { showToast('❌ 导入失败：' + (e && e.message ? e.message : e), true); }
            };
            reader.onerror = () => showToast('❌ 读取文件失败', true);
            reader.readAsText(f);
        });
    }
    inp.click();
}

/* 处理「用其他应用打开 .json」时原生侧暂存的导入内容。
   注意：原生 consumePendingImport 不再自行清空 pendingImport，只有本函数在
   解析/处理成功（或确认是无效 JSON）后才调用 clearPendingImport 清除，
   从而避免在 Web 尚未就绪时就把导入内容丢弃、且无重试机会。 */
function checkNativePendingImport() {
    if (!(window.NativeBridge && NativeBridge.available())) return;
    NativeBridge.consumePendingImport().then(function (r) {
        if (r.available && r.content && r.content.trim()) {
            try {
                applyImportData(safeParseImport(r.content));
                if (NativeBridge.clearPendingImport) NativeBridge.clearPendingImport();
            } catch (e) {
                if (NativeBridge.clearPendingImport) NativeBridge.clearPendingImport();
                showToast('❌ 打开的备份文件不是合法 JSON：' + (e && e.message ? e.message : e), true);
            }
        }
    });
}
window.addEventListener('nativeBackupImport', checkNativePendingImport);

// 粘贴导入：自定义 modal（textarea 限高可滚动 + 固定底部确认/取消按钮），
// 避免原生 prompt 在大段 JSON 下占满屏、确认键被顶出/被键盘遮挡导致无法提交。
function onPasteImportConfirm() {
    var ta = document.getElementById('pasteImportText');
    var v = ta ? ta.value : '';
    closeModal('pasteImportModal');
    if (!v || !v.trim()) { showToast('请输入要导入的备份数据', true); return; }
    try { applyImportData(safeParseImport(v)); }
    catch (e) { showToast('❌ 导入失败：' + (e && e.message ? e.message : e), true); }
}

function openImportModal() {
    closeSettings();
    var modal = document.getElementById('pasteImportModal');
    if (!modal) {
        // 兜底：极少量未内置该 modal 的环境仍用 prompt
        var v = prompt('请粘贴之前备份的 JSON 数据：');
        if (!v) return;
        try { applyImportData(safeParseImport(v)); }
        catch (e) { showToast('❌ 导入失败：' + (e && e.message ? e.message : e), true); }
        return;
    }
    var ta = document.getElementById('pasteImportText');
    if (ta) ta.value = '';
    if (!modal._bound) {
        modal._bound = true;
        var confirmBtn = document.getElementById('pasteImportConfirm');
        var cancelBtn = document.getElementById('pasteImportCancel');
        if (confirmBtn) confirmBtn.addEventListener('click', onPasteImportConfirm);
        if (cancelBtn) cancelBtn.addEventListener('click', function () { closeModal('pasteImportModal'); });
    }
    openModal('pasteImportModal');
    setTimeout(function () { if (ta) ta.focus(); }, 200);
}

/* ============================================================
 * 7.5 CSV 单模块导入 / 导出（打卡记录 / 加班记录 / 工资条）
 * - 各模块独立成表，Excel 可直接打开（带 UTF-8 BOM）
 * - 导入按日期 / 月份合并到现有数据（不整体覆盖），更安全
 * ========================================================== */
function csvEscapeCell(v) {
    if (v == null) v = '';
    v = String(v);
    if (/[",\n\r]/.test(v)) return '"' + v.replace(/"/g, '""') + '"';
    return v;
}
function toCSV(headers, rows) {
    const lines = [headers.map(csvEscapeCell).join(',')];
    rows.forEach(function (r) { lines.push(r.map(csvEscapeCell).join(',')); });
    // 前置 UTF-8 BOM，避免 Excel 打开中文乱码
    return '﻿' + lines.join('\r\n');
}
function parseCSVText(text) {
    text = (text || '').replace(/^﻿/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const rows = [];
    let row = [], field = '', i = 0, inQ = false;
    while (i < text.length) {
        const c = text[i];
        if (inQ) {
            if (c === '"') {
                if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
                inQ = false; i++; continue;
            }
            field += c; i++; continue;
        }
        if (c === '"') { inQ = true; i++; continue; }
        if (c === ',') { row.push(field); field = ''; i++; continue; }
        if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
        field += c; i++; continue;
    }
    if (field.length || row.length) { row.push(field); rows.push(row); }
    // 丢弃完全空行
    return rows.filter(function (r) { return r.length && !(r.length === 1 && r[0].trim() === ''); });
}
// 解析数值：兼容带千分位逗号的数字（如 "1,234.5"，Excel 导出或手填可能出现）
function csvNum(v) {
    const n = parseFloat(String(v == null ? '' : v).replace(/,/g, '').trim());
    return isNaN(n) ? 0 : n;
}
function csvFileName(prefix) {
    const t = new Date();
    return prefix + '_' + t.getFullYear() + util.pad2(t.getMonth() + 1) + util.pad2(t.getDate()) +
        '_' + util.pad2(t.getHours()) + util.pad2(t.getMinutes()) + '.csv';
}
function saveCsvFile(filename, csvText) {
    if (window.NativeBridge && NativeBridge.available()) {
        NativeBridge.saveBackup(filename, csvText).then(function (r) {
            if (r.ok) { closeSettings(); showToast('✅ 已导出 CSV 到「下载」目录：' + (r.filename || '')); }
            else showToast('❌ 导出失败：' + (r.reason || ''), true);
        });
        return;
    }
    const res = triggerDownload(filename, new Blob([csvText], { type: 'text/csv;charset=utf-8' }));
    if (res === 'ok') { closeSettings(); showToast('✅ CSV 已开始下载'); }
    else if (res === 'fail') showToast('❌ 下载失败', true);
    else showToast('⚠️ 当前环境不支持直接下载', true);
}

/* ---- 导出 ---- */
function exportClockCsv() {
    const headers = ['日期', '班次', '上班1', '下班1', '上班2', '下班2'];
    const rows = [];
    Object.keys(S.data).sort().forEach(function (k) {
        const rec = S.data[k];
        if (!rec) return;
        const st = rec.status || {};
        const shift = D.normalizeShiftType(rec.shiftType) === 'night' ? '夜班' : '白班';
        const t = function (v) { const s = (v || '').trim(); return s ? s : ''; };
        rows.push([k, shift, t(st.s1), t(st.e1), t(st.s2), t(st.e2)]);
    });
    if (!rows.length) { showToast('⚠️ 暂无打卡记录可导出', true); return; }
    saveCsvFile(csvFileName('打卡记录'), toCSV(headers, rows));
}
function exportOtCsv() {
    const headers = ['日期', '类型', '时长(小时)'];
    const typeName = { normal: '平时', weekend: '周末', holiday: '节假日' };
    const rows = (S.otData || []).slice().sort(function (a, b) {
        return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0);
    }).map(function (o) {
        return [o.date, typeName[o.type] || o.type || '平时', o.hours];
    });
    if (!rows.length) { showToast('⚠️ 暂无加班记录可导出', true); return; }
    saveCsvFile(csvFileName('加班记录'), toCSV(headers, rows));
}
function exportPayslipCsv() {
    const headers = ['年份', '月份', '实发工资', '补贴', '年终奖'];
    const rows = [];
    Object.keys(S.payslipData).sort().forEach(function (yk) {
        const yd = S.payslipData[yk];
        if (!yd) return;
        const months = yd.months || {};
        for (let i = 1; i <= 12; i++) {
            const m = months[String(i)] || {};
            rows.push([yk, i, m.amount != null ? m.amount : 0, m.subsidy != null ? m.subsidy : 0, '']);
        }
        rows.push([yk, '年终奖', '', '', yd.bonus != null ? yd.bonus : 0]);
    });
    if (!rows.length) { showToast('⚠️ 暂无工资条数据可导出', true); return; }
    saveCsvFile(csvFileName('工资条'), toCSV(headers, rows));
}

/* ---- 导入入口（选文件）---- */
function openCsvImport(kind) {
    if (window.NativeBridge && NativeBridge.available()) {
        NativeBridge.pickBackup().then(function (r) {
            if (r.ok) {
                if (!r.content || !r.content.trim()) { showToast('❌ 读取文件为空', true); return; }
                routeCsvImport(kind, r.content, r.name);
            } else if (!r.cancelled) {
                showToast('❌ 导入失败：' + (r.reason || ''), true);
            }
        });
        return;
    }
    const inp = document.getElementById('csvImportInput');
    if (!inp) { showToast('❌ 当前环境不支持文件选择', true); return; }
    inp.value = '';
    inp.dataset.kind = kind;
    if (!inp._bound) {
        inp._bound = true;
        inp.addEventListener('change', function () {
            const f = inp.files && inp.files[0];
            if (!f) return;
            const reader = new FileReader();
            reader.onload = function (ev) {
                const txt = ev.target && ev.target.result;
                if (!txt) { showToast('❌ 读取文件为空', true); return; }
                routeCsvImport(inp.dataset.kind, txt, f.name);
            };
            reader.onerror = function () { showToast('❌ 读取文件失败', true); };
            reader.readAsText(f);
        });
    }
    inp.click();
}
function routeCsvImport(kind, text, name) {
    const rows = parseCSVText(text);
    if (rows.length < 2) { showToast('❌ 文件为空或仅含表头', true); return; }
    const headers = rows[0].map(function (h) { return (h || '').trim(); });
    const dataRows = rows.slice(1);
    if (kind === 'clock') return importClockCsv(headers, dataRows, name);
    if (kind === 'ot') return importOtCsv(headers, dataRows, name);
    if (kind === 'payslip') return importPayslipCsv(headers, dataRows, name);
}
function importClockCsv(headers, dataRows, name) {
    const iD = headers.indexOf('日期'), iS = headers.indexOf('班次'),
        iS1 = headers.indexOf('上班1'), iE1 = headers.indexOf('下班1'),
        iS2 = headers.indexOf('上班2'), iE2 = headers.indexOf('下班2');
    if (iD < 0) { showToast('❌ CSV 缺少「日期」列', true); return; }
    const map = {}; let added = 0, skipped = 0;
    dataRows.forEach(function (r) {
        const date = (r[iD] || '').trim();
        if (!util.isValidDateKey(date)) { skipped++; return; }
        const shiftRaw = (iS >= 0 ? (r[iS] || '').trim() : '');
        const shiftType = (shiftRaw === '夜班' || shiftRaw === 'night') ? 'night' : 'day';
        const t = function (v) { const s = (v == null ? '' : String(v)).trim(); return s ? s : null; };
        map[date] = {
            shiftType: shiftType,
            status: { s1: t(iS1 >= 0 ? r[iS1] : null), e1: t(iE1 >= 0 ? r[iE1] : null),
                s2: t(iS2 >= 0 ? r[iS2] : null), e2: t(iE2 >= 0 ? r[iE2] : null) }
        };
        added++;
    });
    if (!added) { showToast('❌ 未识别到有效打卡记录', true); return; }
    if (!confirm('将导入 / 合并 ' + added + ' 条打卡记录（按日期合并，已存在的日期将被覆盖）。确定继续吗？')) return;
    Object.keys(map).forEach(function (k) { S.data[k] = map[k]; });
    D.saveData();
    App.invalidate('stats', 'chart', 'history', 'calendar', 'salary', 'otSummary', 'dataStatus');
    App.calendar.commit();
    closeSettings();
    showToast('✅ 已合并导入 ' + added + ' 条打卡记录' + (skipped ? ('，跳过 ' + skipped + ' 条无效') : ''));
}
function importOtCsv(headers, dataRows, name) {
    const iD = headers.indexOf('日期'), iT = headers.indexOf('类型'), iH = headers.indexOf('时长(小时)');
    if (iD < 0 || iH < 0) { showToast('❌ CSV 缺少「日期」或「时长(小时)」列', true); return; }
    const typeMap = { '平时': 'normal', '周末': 'weekend', '节假日': 'holiday',
        normal: 'normal', weekend: 'weekend', holiday: 'holiday' };
    const list = []; let skipped = 0;
    dataRows.forEach(function (r) {
        const date = (r[iD] || '').trim();
        const hours = csvNum(iH >= 0 ? (r[iH] || '') : '');
        if (!util.isValidDateKey(date) || !(hours > 0)) { skipped++; return; }
        const type = typeMap[(iT >= 0 ? (r[iT] || '').trim() : '平时')] || 'normal';
        list.push({ date: date, type: type, hours: util.round2(hours) });
    });
    if (!list.length) { showToast('❌ 未识别到有效加班记录', true); return; }
    if (!confirm('将合并导入 ' + list.length + ' 条加班记录（同日期同类型将覆盖）。确定继续吗？')) return;
    list.forEach(function (nr) {
        const idx = S.otData.findIndex(function (o) { return o.date === nr.date && o.type === nr.type; });
        if (idx >= 0) S.otData[idx].hours = nr.hours;
        else { nr.id = util.nextRecordId(); S.otData.push(nr); }
    });
    D.saveOT();
    App.invalidate('otList', 'otSummary', 'salary', 'dataStatus');
    App.invalidateOvertime();
    closeSettings();
    showToast('✅ 已合并导入 ' + list.length + ' 条加班记录' + (skipped ? ('，跳过 ' + skipped + ' 条无效') : ''));
}
function importPayslipCsv(headers, dataRows, name) {
    const iY = headers.indexOf('年份'), iM = headers.indexOf('月份'),
        iA = headers.indexOf('实发工资'), iS = headers.indexOf('补贴'), iB = headers.indexOf('年终奖');
    if (iY < 0 || iM < 0) { showToast('❌ CSV 缺少「年份」或「月份」列', true); return; }
    let added = 0, skipped = 0;
    const ensureYear = function (y) { if (!S.payslipData[y]) S.payslipData[y] = { months: {}, bonus: 0 }; };
    dataRows.forEach(function (r) {
        const year = (r[iY] || '').trim();
        const monthRaw = (r[iM] || '').trim();
        if (!/^\d{4}$/.test(year)) { skipped++; return; }
        if (monthRaw === '年终奖' || monthRaw === '') {
            const bonus = csvNum(iB >= 0 ? (r[iB] || '') : '');
            if (!(bonus > 0)) { skipped++; return; }
            ensureYear(year); S.payslipData[year].bonus = util.round2(bonus); added++; return;
        }
        const mi = parseInt(monthRaw, 10);
        if (!(mi >= 1 && mi <= 12)) { skipped++; return; }
        const amount = csvNum(iA >= 0 ? (r[iA] || '') : '0');
        const subsidy = csvNum(iS >= 0 ? (r[iS] || '') : '0');
        ensureYear(year);
        S.payslipData[year].months[String(mi)] = { amount: util.round2(amount), subsidy: util.round2(subsidy) };
        added++;
    });
    if (!added) { showToast('❌ 未识别到有效工资条记录', true); return; }
    if (!confirm('将合并导入 ' + added + ' 条工资条记录（按年份 + 月份合并）。确定继续吗？')) return;
    D.savePayslipData();
    App.invalidate('salary');
    closeSettings();
    showToast('✅ 已合并导入 ' + added + ' 条工资条记录' + (skipped ? ('，跳过 ' + skipped + ' 条无效') : ''));
}

/* CSV 数据交换弹窗 */
function openCsvExchange() {
    const modal = document.getElementById('csvExchangeModal');
    if (modal) openModal('csvExchangeModal');
}
function closeCsvExchange() {
    const modal = document.getElementById('csvExchangeModal');
    if (modal) closeModal('csvExchangeModal');
}

function clearAllData() {
    if (!confirm('【第1次确认 · 共3步】\n将删除本地所有打卡记录、工资配置、排班规则！\n建议先备份。是否继续？')) return;
    if (!confirm('【第2次确认 · 共3步】\n再次提醒：所有数据将被永久删除，不可恢复！\n是否继续？')) return;
    // 第3次：密码验证
    const pwdInput = document.getElementById('clearPwdInput');
    if (pwdInput) pwdInput.value = '';
    openModal('clearPasswordModal');
    setTimeout(() => { if (pwdInput) { pwdInput.focus(); } }, 200);
}

function executeClearAllData() {
    const pwdInput = document.getElementById('clearPwdInput');
    if (!pwdInput) return;
    const pwd = (pwdInput.value || '').trim();
    const stored = store.read('wt_clear_pwd') || '1234';
    if (pwd !== stored) {
        showToast('❌ 密码错误，清空已取消', true);
        pwdInput.value = '';
        pwdInput.focus();
        return;
    }
    closeModal('clearPasswordModal');
    // 1) 打卡工时
    D.replaceAllData({});
    // 2) 工资相关（配置 / 工资条 / 薪资方案 / 修改记录）
    D.resetSalaryConfig();
    S.payslipData = {}; D.savePayslipData();
    S.salarySchemes = {}; D.saveSalarySchemes();
    S.salaryChangeLog = []; D.saveSalaryChangeLog();
    // 3) 加班 / 请假
    S.otData = []; D.saveOT();
    S.leaveData = []; D.saveLeave();
    // 4) 节假日
    S.holidayDates = new Set(); D.saveHolidayDates();
    // 5) 排班 / 班别时段 / 目标工时
    S.schedule = App.schedule.defaultSchedule(); App.schedule.saveSchedule();
    D.resetShiftSchedules(); D.saveShiftSchedules();
    D.resetTargetHours();
    // 6) 备份状态
    store.remove(KEY.backupCount);
    store.remove(KEY.backupAt);
    // 7) 视图复位
    S.shiftType = 'day';
    S.selected = util.today();
    S.view.y = S.selected.getFullYear();
    S.view.m = S.selected.getMonth();
    App.invalidate('otList', 'otSummary', 'leaveList', 'salary', 'dataStatus', 'calendar');
    App.invalidateOvertime();
    App.calendar.commit();
    closeSettings();
    showToast('✅ 所有数据已清空（含打卡、工资配置、工资条、加班、请假、排班等）');
}

/* ============================================================
 * 9. 数据状态与备份提醒
 * ========================================================== */
function backupStatus() {
    const total = Object.keys(S.data).length;
    const base = parseInt(store.read(KEY.backupCount), 10);
    const at = parseInt(store.read(KEY.backupAt), 10);
    const backedUp = isFinite(base) && isFinite(at) && at > 0;
    return {
        total: total,
        at: backedUp ? at : 0,
        pending: backedUp ? Math.max(0, total - base) : total
    };
}

function refreshDataStatus() {
    const el = document.getElementById('backupStatus');
    if (el) {
        const s = backupStatus();
        if (!s.total) el.textContent = '暂无打卡记录';
        else if (!s.at) el.textContent = '⚠️ 尚未备份过 · 共 ' + s.total + ' 天记录，建议立即备份';
        else {
            const d = Math.max(0, Math.round((Date.now() - s.at) / DAY));
            el.textContent = '上次备份：' + (d === 0 ? '今天' : d + ' 天前') +
                (s.pending > 0 ? ' · 此后新增 ' + s.pending + ' 天' : ' · 已同步');
        }
        el.classList.toggle('warn', s.total > 0 && (!s.at || s.pending >= BACKUP_THRESHOLD));
    }
    const modeEl = document.getElementById('storageMode');
    if (modeEl) modeEl.textContent = '数据存储：' + App.store.modeLabel + persistSuffix();

    const verEl = document.getElementById('cacheVerVal');
    if (verEl) verEl.textContent = 'v' + APP_VERSION;
}

/**
 * 数据存储状态后缀。
 * v3.9.6 起数据落在原生 SQLite（应用私有库，随 App 卸载清除，不受浏览器缓存清理影响），
 * 不再有 Web 持久桶的概念，故此处不再附加任何警告。
 */
function persistSuffix() {
    return '';
}

function autoBackupRemind() {
    const s = backupStatus();
    if (s.pending < BACKUP_THRESHOLD) return;
    if (!confirm('自上次备份后已新增 ' + s.pending + ' 天打卡记录（共 ' + s.total + ' 天）。\n' +
        '浏览器数据可能因清理缓存而丢失，建议现在备份。是否立即备份？')) return;
    downloadBackup();
}

/* ============================================================
 * 10. 导出到 App 命名空间
 * ========================================================== */
App.ui = {
    // Toast
    showToast: showToast,

    // 备份载荷（WebDAV 云备份复用：保证云端与「保存到本地」内容完全一致）
    buildBackupJSON: buildBackupJSON,
    buildBackupFileName: buildBackupFileName,
    safeParseImport: safeParseImport,
    applyImportData: applyImportData,
    markBackedUp: markBackedUp,

    // 弹窗
    openModal: openModal,
    closeModal: closeModal,
    closeConfirmModal: closeConfirmModal,

    // 删除确认
    confirmDeleteRecord: confirmDeleteRecord,
    doConfirmedDelete: doConfirmedDelete,
    pendingDelete: null,
    pendingRecordDel: null,

    // 设置
    openSettings: openSettings,
    closeSettings: closeSettings,
    closeAbout: closeAbout,
    closeMakeupModal: closeMakeupModal,
    closeShiftSettings: closeShiftSettings,
    closeCopyFallback: closeCopyFallback,
    refreshCalDefaultSwitch: refreshCalDefaultSwitch,
    toggleCalDefault: toggleCalDefault,
    refreshLeaveCountSwitch: refreshLeaveCountSwitch,
    toggleLeaveCount: toggleLeaveCount,
    openShiftSettings: openShiftSettings,
    applyShiftSettings: applyShiftSettings,
    resetShiftSettingsAction: resetShiftSettingsAction,
    promptTargetHours: promptTargetHours,

    // 排班周期规则
    openScheduleSettings: openScheduleSettings,
    closeScheduleSettings: closeScheduleSettings,
    toggleScheduleEnable: toggleScheduleEnable,
    renderScheduleTemplates: renderScheduleTemplates,
    renderScheduleCycle: renderScheduleCycle,
    renderSchedulePreview: renderSchedulePreview,
    renderScheduleRangeMode: renderScheduleRangeMode,
    bindScheduleBaseDate: bindScheduleBaseDate,
    bindScheduleRangeInputs: bindScheduleRangeInputs,
    applyScheduleSettings: applyScheduleSettings,
    resetScheduleSettings: resetScheduleSettings,

    // 关于
    openAbout: openAbout,
    loadAboutData: loadAboutData,
    checkForUpdates: checkForUpdates,
    clearCacheAndReload: clearCacheAndReload,
    renderChangelog: renderChangelog,
    get APP_VERSION() { return APP_VERSION; },

    // 下载/备份/导入
    dlEnv: dlEnv,
    triggerDownload: triggerDownload,
    buildBackupJSON: buildBackupJSON,
    buildBackupFileName: buildBackupFileName,
    showCopyFallback: showCopyFallback,
    downloadBackup: downloadBackup,
    shareBackup: shareBackup,
    copyData: copyData,
    applyImportData: applyImportData,
    openImportFromFile: openImportFromFile,
    openImportModal: openImportModal,
    checkNativePendingImport: checkNativePendingImport,
    clearAllData: clearAllData,
    executeClearAllData: executeClearAllData,
    markBackedUp: markBackedUp,

    // CSV 单模块导入 / 导出
    exportClockCsv: exportClockCsv,
    exportOtCsv: exportOtCsv,
    exportPayslipCsv: exportPayslipCsv,
    openCsvImport: openCsvImport,
    openCsvExchange: openCsvExchange,
    closeCsvExchange: closeCsvExchange,

    // 数据状态
    backupStatus: backupStatus,
    refreshDataStatus: refreshDataStatus,
    autoBackupRemind: autoBackupRemind
};

// 设置 pendingDelete 的 setter（供日历模块使用）
Object.defineProperty(App.ui, 'pendingDelete', {
    get: () => pendingDelete,
    set: (v) => { pendingDelete = v; }
});
Object.defineProperty(App.ui, 'pendingRecordDel', {
    get: () => pendingRecordDel,
    set: (v) => { pendingRecordDel = v; }
});

})();
