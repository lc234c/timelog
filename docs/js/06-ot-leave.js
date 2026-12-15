'use strict';
/*!
 * 工时记录 · 06-ot-leave.js（加班/请假 UI）
 */
(function () {

const { util, state: S, data: D, CONST } = App;
const { OT_NAME, OT_RATE } = CONST;

const LEAVE_NAME = { personal: '事假', sick: '病假', other: '其他', annual: '年休假' };
const padId = (id) => String(id || 0).padStart(20, '0');

/* ============================================================
 * 1. 编辑状态
 * ========================================================== */
let leaveUnit = 'day';
let editingOTId = null;
let editingLeaveId = null;

/* ---- 加班弹窗控件联动监视器 ----
 * 部分 Android WebView 中 <select> 改变值时并不稳定派发 change
 * （常见表现：只派发 click，或原生选择器返回后什么都不派发），
 * 导致「切换加班类型 → 自动填充时长」在真机上失效。
 * 因此不再依赖任何单一事件，而是三管齐下：
 *   1) 同时挂 change / input / click（桌面浏览器即时响应）；
 *   2) 轻量轮询兜底，比对控件实际值是否变化（真机可靠）；
 *   3) 提交时再做一次兜底校正（见 submitOvertime）。 */
let otModalTimer = null;
let otModalSync = null;
let otHoursTouched = false;   /* 用户是否手动改过时长 */
let otAutoHours = null;       /* 当前类型对应的默认时长，提交时用于兜底判断 */
let batchOtTimer = null;
let batchOtLastType = null;

function stopOtModalWatch() {
    if (otModalTimer) { clearInterval(otModalTimer); otModalTimer = null; }
    otModalSync = null;
}

function startOtModalWatch(syncFn) {
    stopOtModalWatch();
    otModalSync = syncFn;
    otModalTimer = setInterval(function () {
        const modal = document.getElementById('overtimeModal');
        /* 弹窗已关闭则停止监视，避免空转 */
        if (!modal || !modal.classList.contains('show')) { stopOtModalWatch(); return; }
        if (otModalSync) otModalSync();
    }, 200);
}

/* ============================================================
 * 2. 加班列表渲染
 * ========================================================== */
function renderOvertimeList() {
    const box = document.getElementById('otList');
    if (!box) return;
    const range = App.stats.statsViewRange();
    const inRange = (o) => util.isValidDateKey(o.date) && o.date >= range.start && o.date <= range.end;
    const totalHours = S.otData.filter(inRange).reduce((s, o) => s + (o.hours || 0), 0);
    const hourEl = document.getElementById('otSectionHour');
    if (hourEl) hourEl.textContent = '(' + util.round2(totalHours).toFixed(2) + ' h)';
    const rows = S.otData.filter(inRange).sort((a, b) => (b.date + padId(b.id)).localeCompare(a.date + padId(a.id)));
    if (!rows.length) {
        box.innerHTML = '<div class="record-empty">' + util.esc(range.start) + ' ~ ' + util.esc(range.end) + ' 期间，暂无加班记录</div>';
        return;
    }
    box.textContent = '';
    const frag = document.createDocumentFragment();
    var sv = App.stats.statsMonth();
    var otCfg = D.getSalaryConfigForMonth(sv.y, sv.m);
    rows.forEach((o) => {
        var hourlyRate = App.salary.hourlyWage(otCfg);
        var pay = o.hours * hourlyRate * OT_RATE[o.type];
        const item = document.createElement('div');
        item.className = 'record-item';
        item.dataset.id = o.id;
        /* 统计页只做展示：不带删除按钮，行也不可点。
         * 加班的编辑与删除统一放在首页「选中日加班记录」处，
         * 避免同一件事有两个入口导致误操作。 */
        item.innerHTML =
            '<div class="record-item-left"><span class="record-dot" style="background:' + util.rateColor(o.type) + '"></span>' +
            '<div><div class="record-title">' + util.esc(OT_NAME[o.type] || o.type) + '</div>' +
            '<div class="record-sub">' + util.esc(o.date) + ' · ' + o.hours.toFixed(2) + 'h</div></div></div>' +
            '<div class="record-amount">¥' + pay.toFixed(2) + '</div>';
        frag.appendChild(item);
    });
    box.appendChild(frag);
}

/* ============================================================
 * 3. 请假列表渲染
 * ========================================================== */
function renderLeaveList() {
    const box = document.getElementById('leaveList');
    if (!box) return;
    const range = App.stats.statsViewRange();
    const inRange = (l) => util.isValidDateKey(l.start) && l.end >= range.start && l.start <= range.end;
    const totalHours = S.leaveData.filter(inRange).reduce((s, l) => s + (l.hours || 0), 0);
    const hourEl = document.getElementById('leaveSectionHour');
    if (hourEl) hourEl.textContent = '(' + util.round2(totalHours).toFixed(2) + ' h)';
    const rows = S.leaveData.filter(inRange).sort((a, b) => (b.start + padId(b.id)).localeCompare(a.start + padId(a.id)));
    if (!rows.length) {
        box.innerHTML = '<div class="record-empty">' + util.esc(range.start) + ' ~ ' + util.esc(range.end) + ' 期间，暂无请假/调休记录</div>';
        return;
    }
    box.textContent = '';
    const frag = document.createDocumentFragment();
    rows.forEach((l) => {
        const item = document.createElement('div');
        item.className = 'record-item';
        item.dataset.id = l.id;
        /* 统计页只做展示：不带删除按钮，行也不可点。
         * 请假 / 调休的编辑与删除统一放在首页「选中日请假记录」处，
         * 避免同一件事有两个入口导致误操作。 */
        item.innerHTML =
            '<div class="record-item-left"><span class="record-dot" style="background:var(--warning)"></span>' +
            '<div><div class="record-title">' + util.esc(LEAVE_NAME[l.type] || l.type) + '</div>' +
            '<div class="record-sub">' + util.esc(l.start) + ' ~ ' + util.esc(l.end) + ' · ' + util.esc(l.unit === 'hour' ? '按小时' : '按天') + '</div></div></div>';
        frag.appendChild(item);
    });
    box.appendChild(frag);
}

/* ============================================================
 * 4. 加班编辑器
 * ========================================================== */
function dateKeyToCN(s) {
    const d = util.parseDateKey(s);
    if (!d) return '';
    const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + weekdays[d.getDay()];
}

/* 取某加班类型的默认时长（小时）：G1 平时 2h，G2 周休日 / G3 节假日 10h */
function defaultOtHours(type) {
    const map = CONST.OT_DEFAULT_HOURS || {};
    var v = map[type];
    return (v == null) ? 2 : v;
}

function openOvertimeModal(record) {
    /* 防御：只有「像加班记录的对象」才按编辑态处理。
     * 否则调用方误把 DOM 事件对象传进来时，会导致标题变成「编辑加班记录」、
     * 时长被填成 "undefined"，且默认时长联动被跳过。 */
    if (!record || typeof record !== 'object' || !record.date) record = null;

    editingOTId = record ? record.id : null;
    const fallback = util.toDateKey(new Date());
    const todayStr = util.isValidDateKey(util.toDateKey(S.selected)) ? util.toDateKey(S.selected) : fallback;
    const dateKey = record ? record.date : todayStr;

    const dEl = document.getElementById('otDate');
    const tEl = document.getElementById('otType');
    const hEl = document.getElementById('otHours');
    const lbEl = document.getElementById('otDateLabel');

    /* 每次打开重置「手动改过时长」标记 */
    otHoursTouched = false;
    otAutoHours = null;

    /* 按当前控件值刷新默认时长。
     * 编辑已有记录时保持原时长不变；用户手动改过时长后也不再覆盖。 */
    const applyDefaultHours = function () {
        if (!hEl || record || otHoursTouched) return;
        const type = tEl ? tEl.value : util.defaultOtType(dEl ? dEl.value : dateKey);
        otAutoHours = defaultOtHours(type);
        hEl.value = String(otAutoHours);
    };

    /* 核心联动：以「控件实际值」为准，而不是以事件为准。
     * 轮询与事件都调用这里，值没变则什么都不做。 */
    let lastType = null, lastDate = null;
    const syncByValue = function () {
        if (record) return;
        const curType = tEl ? tEl.value : null;
        const curDate = dEl ? dEl.value : null;

        if (curDate && curDate !== lastDate) {
            lastDate = curDate;
            /* 日期变了 → 重新判定类型 */
            if (tEl && curDate) tEl.value = util.defaultOtType(curDate);
            if (lbEl) lbEl.textContent = dateKeyToCN(curDate);
        }
        if (tEl && tEl.value !== lastType) {
            lastType = tEl.value;
            applyDefaultHours();
        }
    };

    if (dEl) {
        dEl.value = util.isValidDateKey(dateKey) ? dateKey : todayStr;
        lastDate = dEl.value;
        /* 三个事件都挂，桌面端即时生效 */
        dEl.onchange = syncByValue;
        dEl.oninput = syncByValue;
    }
    if (lbEl) lbEl.textContent = dateKeyToCN(dEl && dEl.value ? dEl.value : dateKey);

    if (tEl) {
        tEl.value = (record && record.type) || util.defaultOtType(dateKey);
        lastType = tEl.value;
        tEl.onchange = syncByValue;
        tEl.oninput = syncByValue;
        tEl.onclick = syncByValue;
        tEl.onblur = syncByValue;
    }

    if (hEl) {
        if (record) {
            hEl.value = String(record.hours);
        } else {
            otAutoHours = defaultOtHours(tEl ? tEl.value : util.defaultOtType(dateKey));
            hEl.value = String(otAutoHours);
        }
        hEl.oninput = function () { otHoursTouched = true; };
        hEl.onchange = function () { otHoursTouched = true; };
    }

    const delBtn = document.getElementById('deleteOvertimeBtn');
    if (delBtn) delBtn.style.display = record ? '' : 'none';

    const titleEl = document.getElementById('overtimeModalTitle');
    if (titleEl) titleEl.textContent = record ? '编辑加班记录' : '加班登记';

    App.ui.openModal('overtimeModal');

    /* 轮询兜底：真机上 select 可能不派发 change，这里按值比对兜住 */
    if (!record) startOtModalWatch(syncByValue);
    else stopOtModalWatch();
}

function submitOvertime() {
    const dEl = document.getElementById('otDate'),
        tEl = document.getElementById('otType'),
        hEl = document.getElementById('otHours');
    if (!tEl || !hEl) return;
    let rawDate = dEl ? dEl.value : '';
    if (!util.isValidDateKey(rawDate)) {
        rawDate = util.isValidDateKey(util.toDateKey(S.selected)) ? util.toDateKey(S.selected) : util.toDateKey(new Date());
    }
    /* 提交前最后一道兜底：只要用户全程没手动改过时长，
     * 就以「当前选中的类型」为准重算时长。
     * 这样即使弹窗内的联动因真机 WebView 异常完全没生效，
     * 也不会把上一个类型的时长错存下来。 */
    if (!editingOTId && !otHoursTouched) {
        const expect = defaultOtHours(tEl.value);
        if (parseFloat(hEl.value) !== expect) hEl.value = String(expect);
        otAutoHours = expect;
    }
    const rec = { date: rawDate, type: tEl.value, hours: parseFloat(hEl.value) };
    if (!util.isValidDateKey(rec.date)) { App.ui.showToast('请选择有效日期！', true); return; }
    if (!(rec.hours > 0)) { App.ui.showToast('请输入有效的加班时长！', true); return; }

    if (editingOTId) {
        const target = S.otData.find((o) => o.id == editingOTId);
        if (target) {
            // 检查除自身外是否已有同日同类型记录
            var dup = S.otData.find(function(o) { return o.id != editingOTId && o.date === rec.date && o.type === rec.type; });
            if (dup) { App.ui.showToast('⚠️ 该日期已存在同类型加班记录', true); return; }
            target.type = rec.type;
            target.hours = util.round2(rec.hours);
            target.date = rec.date;
            App._markOtDirty();
            D.saveOT();
            App.invalidate('otList', 'otSummary', 'salary');
        }
        editingOTId = null;
    } else {
        var added = D.addOvertime(rec);
        if (!added) return; // addOvertime 内部已提示重复
    }
    App.ui.closeModal('overtimeModal');
    stopOtModalWatch();
    App.ui.showToast('加班登记成功');
}

function deleteOvertimeFromModal() {
    if (!editingOTId) { App.ui.closeModal('overtimeModal'); stopOtModalWatch(); return; }
    App.ui.confirmDeleteRecord('ot', editingOTId);
    App.ui.closeModal('overtimeModal');
    stopOtModalWatch();
    editingOTId = null;
}

/* ============================================================
 * 5. 请假编辑器
 * ========================================================== */
function openLeaveModal(record) {
    editingLeaveId = record ? record.id : null;
    const todayStr = util.toDateKey(S.selected);
    const s = document.getElementById('leaveStart'),
        e = document.getElementById('leaveEnd'),
        hd = document.getElementById('leaveHourDate');
    if (record) {
        if (s) s.value = record.start || todayStr;
        if (e) e.value = record.end || todayStr;
        if (hd) hd.value = record.start || todayStr;
        leaveUnit = record.unit === 'hour' ? 'hour' : 'day';
    } else {
        if (s && !s.value) s.value = todayStr;
        if (e && !e.value) e.value = todayStr;
        if (hd && !hd.value) hd.value = todayStr;
        leaveUnit = 'day';
    }
    const tEl = document.getElementById('leaveType');
    if (tEl) tEl.value = (record && record.type) || (tEl.value || 'personal');
    util.$$('.leave-unit-opt').forEach((o) => o.classList.toggle('selected', o.dataset.unit === leaveUnit));
    const dayF = document.getElementById('leaveDayFields'),
        hourF = document.getElementById('leaveHourFields');
    if (dayF) dayF.style.display = leaveUnit === 'day' ? 'block' : 'none';
    if (hourF) hourF.style.display = leaveUnit === 'hour' ? 'block' : 'none';
    const delBtn = document.getElementById('deleteLeaveBtn');
    if (delBtn) delBtn.style.display = record ? '' : 'none';
    const titleEl = document.getElementById('leaveModalTitle');
    if (titleEl) titleEl.textContent = record ? '编辑请假记录' : '请假 / 调休登记';
    App.ui.openModal('leaveModal');
}

function submitLeave() {
    const tEl = document.getElementById('leaveType');
    if (!tEl) return;
    const rec = { type: tEl.value, unit: leaveUnit };
    if (rec.unit === 'hour') {
        const hd = document.getElementById('leaveHourDate'),
            hh = document.getElementById('leaveHours');
        rec.start = hd ? hd.value : '';
        rec.end = rec.start;
        rec.hours = parseFloat(hh && hh.value);
    } else {
        const s = document.getElementById('leaveStart'),
            e = document.getElementById('leaveEnd');
        rec.start = s ? s.value : '';
        rec.end = e ? e.value : '';
    }
    const r = D.normalizeLeave(rec);
    if (!r) { App.ui.showToast('请完整填写请假信息！', true); return; }
    if (editingLeaveId) {
        const target = S.leaveData.find((l) => l.id === editingLeaveId);
        if (target) {
            Object.assign(target, r);
            target.id = editingLeaveId;
            App._markOtDirty();
            D.saveLeave();
            /* 'calendar' 必须带上：月历上「假」角标要跟着这次编辑刷新，
             * 否则登记/改完假，日历上还是旧的角标。 */
            App.invalidate('leaveList', 'salary', 'tabStats', 'chart', 'selected', 'calendar');
        }
        editingLeaveId = null;
    } else {
        D.addLeave(r);
    }
    App.ui.closeModal('leaveModal');
    App.ui.showToast('请假登记成功');
}

function deleteLeaveFromModal() {
    if (!editingLeaveId) { App.ui.closeModal('leaveModal'); return; }
    App.ui.confirmDeleteRecord('leave', editingLeaveId);
    App.ui.closeModal('leaveModal');
    editingLeaveId = null;
}

function setLeaveUnit(unit) {
    leaveUnit = unit;
    util.$$('.leave-unit-opt').forEach((o) => o.classList.toggle('selected', o.dataset.unit === unit));
    const dayF = document.getElementById('leaveDayFields');
    const hourF = document.getElementById('leaveHourFields');
    if (dayF) dayF.style.display = unit === 'day' ? 'block' : 'none';
    if (hourF) hourF.style.display = unit === 'hour' ? 'block' : 'none';
}

/* ============================================================
 * 6. 批量加班
 * ========================================================== */
const batchOt = {
    mode: false,
    selected: new Set()
};

function toggleBatchOtMode() {
    batchOt.mode = !batchOt.mode;
    batchOt.selected.clear();
    var bar = document.getElementById('batchOtBar');
    var btn = document.getElementById('batchOtBtn');
    if (bar) bar.style.display = batchOt.mode ? 'flex' : 'none';
    if (btn) {
        btn.classList.toggle('active', batchOt.mode);
        btn.textContent = batchOt.mode ? '✓ 选择中' : '📋 批量';
    }
    /* 进入批量模式时，强制把时长同步为当前类型的默认值（G1 2h / G2·G3 10h） */
    if (batchOt.mode) resetBatchOtHours();
    updateBatchOtCount();
    App.invalidate('calendar');
}

/* 进入批量模式时，强制把时长重置为当前类型的默认值（不残留上次的值） */
function resetBatchOtHours() {
    var tEl = document.getElementById('batchOtType');
    var hEl = document.getElementById('batchOtHours');
    if (!tEl || !hEl) return;
    batchOtLastType = tEl.value;
    hEl.value = String(defaultOtHours(tEl.value));
}

/* 批量加班：切类型时时长跟着切成对应默认值。
 * 同样受真机 WebView「select 不派发 change」影响，故按值比对而非按事件。 */
function syncBatchOtDefaultHours() {
    var tEl = document.getElementById('batchOtType');
    var hEl = document.getElementById('batchOtHours');
    if (!tEl || !hEl) return;
    if (tEl.value === batchOtLastType) return;   // 类型值没变就不动，避免覆盖用户输入
    batchOtLastType = tEl.value;
    hEl.value = String(defaultOtHours(tEl.value));
}

/* 绑定批量加班类型联动：change / input / click 三事件 + 轮询兜底 */
function bindBatchOtDefaults() {
    var tEl = document.getElementById('batchOtType');
    if (!tEl) return;
    if (!tEl.dataset.bound) {
        tEl.dataset.bound = '1';
        tEl.addEventListener('change', syncBatchOtDefaultHours);
        tEl.addEventListener('input', syncBatchOtDefaultHours);
        tEl.addEventListener('click', syncBatchOtDefaultHours);
        tEl.addEventListener('blur', syncBatchOtDefaultHours);
    }
    /* 轮询兜底（真机 select 不派发 change 时依然生效） */
    if (batchOtTimer) return;
    batchOtTimer = setInterval(function () {
        const bar = document.getElementById('batchOtBar');
        if (!bar || bar.style.display === 'none') return;
        syncBatchOtDefaultHours();
    }, 200);
}

function toggleBatchOtDate(ds) {
    if (batchOt.selected.has(ds)) batchOt.selected.delete(ds);
    else batchOt.selected.add(ds);
    updateBatchOtCount();
    App.invalidate('calendar');
}

function updateBatchOtCount() {
    var el = document.getElementById('batchOtCount');
    if (el) el.textContent = batchOt.selected.size;
}

function submitBatchOt() {
    if (!batchOt.selected.size) { App.ui.showToast('请先在日历上勾选日期', true); return; }
    var tEl = document.getElementById('batchOtType');
    var hEl = document.getElementById('batchOtHours');
    if (!tEl || !hEl) return;
    var type = tEl.value;
    var hours = parseFloat(hEl.value);
    if (!(hours > 0)) { App.ui.showToast('请输入有效的加班时长', true); return; }
    var count = 0;
    batchOt.selected.forEach(function(ds) {
        if (!util.isValidDateKey(ds)) return;
        D.addOvertime({ date: ds, type: type, hours: util.round2(hours) });
        count++;
    });
    App.ui.showToast('已批量登记 ' + count + ' 天加班');
    toggleBatchOtMode();
    App.invalidate('otList', 'otSummary', 'salary', 'calendar');
}

function cancelBatchOt() {
    if (batchOt.mode) toggleBatchOtMode();
}

/* ============================================================
 * 7. 节假日管理（数据层已有，UI 预留扩展）
 * ========================================================== */
// 节假日数据通过 S.holidayDates 访问，保存调用 D.saveHolidayDates()

/* ============================================================
 * 8. 注册渲染函数
 * ========================================================== */
App.registerRender('otList', renderOvertimeList);
App.registerRender('leaveList', renderLeaveList);

/* ============================================================
 * 9. 导出到 App 命名空间
 * ========================================================== */
App.batchOt = batchOt;

App.otLeave = {
    renderOvertimeList: renderOvertimeList,
    renderLeaveList: renderLeaveList,
    openOvertimeModal: openOvertimeModal,
    submitOvertime: submitOvertime,
    deleteOvertimeFromModal: deleteOvertimeFromModal,
    openLeaveModal: openLeaveModal,
    submitLeave: submitLeave,
    deleteLeaveFromModal: deleteLeaveFromModal,
    setLeaveUnit: setLeaveUnit,
    dateKeyToCN: dateKeyToCN,
    toggleBatchOtMode: toggleBatchOtMode,
    toggleBatchOtDate: toggleBatchOtDate,
    updateBatchOtCount: updateBatchOtCount,
    submitBatchOt: submitBatchOt,
    cancelBatchOt: cancelBatchOt,
    bindBatchOtDefaults: bindBatchOtDefaults,
    LEAVE_NAME: LEAVE_NAME
};

})();
