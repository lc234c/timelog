'use strict';
/*!
 * 工时记录 · 09-app.js（事件绑定 + 初始化 + 启动入口）
 */
(function () {

const { util, state: S, store, db, data: D, CONST, calendar: Cal, stats: St,
        otLeave: OL, salaryUI: SalUI, ui: UI } = App;
const { $, $$, on: _onStub } = util;

/* ============================================================
 * 1. DOM 元素缓存
 * ========================================================== */
App.els = {};

function cacheEls() {
    Object.assign(App.els, {
        clock: $('#clock'),
        calGrid: $('#calGrid'),
        calTitle: $('#calTitle'),
        collapseCal: $('#collapseCal'),
        btnText: $('#btnText'),
        punchBtn: $('#punchBtn'),
        totalHours: $('#totalHours'),
        punchCount: $('#punchCount'),
        shiftBar: $('#shiftBar'),
        selDateText: $('#selDateText'),
        shiftText: $('#shiftText'),
        shiftSelect: $('#shiftSelect'),
        expandIcon: $('#expandIcon'),
        todayDetail: $('#todayDetail'),
        todayStatsCard: $('#todayStatsCard'),
        chartCanvas: $('#hoursChart'),
        chartSummary: $('#chartSummary'),
        toast: $('#appToast')
    });
}

/* ============================================================
 * 2. 事件绑定辅助
 * ========================================================== */
function on(target, ev, fn, opt) {
    if (!target) { console.warn('[bind] 元素不存在，跳过：' + ev); return; }
    target.addEventListener(ev, fn, opt);
}
const onId = (id, ev, fn, opt) => on(document.getElementById(id), ev, fn, opt);

/* ============================================================
 * 3. Tab 切换
 * ========================================================== */
function initTabbar() {
    const items = $$('.tabbar-item');
    const panels = {
        tabPunch: document.getElementById('tabPunch'),
        tabStats: document.getElementById('tabStats'),
        tabSalary: document.getElementById('tabSalary')
    };
    function activate(name) {
        items.forEach((it) => it.classList.toggle('active', it.getAttribute('data-tab') === name));
        Object.keys(panels).forEach((k) => {
            if (panels[k]) panels[k].classList.toggle('active', k === name);
        });
        if (name === 'tabStats') {
            St.ensureHistoryRange();
            App.invalidate('tabStats', 'history', 'chart', 'otList', 'leaveList');
        } else if (name === 'tabSalary') {
            SalUI.renderSalaryMonth();
            if (SalUI.payslipActive) SalUI.renderPayslip();
            App.invalidate('salary');
        } else {
            App.invalidate('stats', 'otReminder');
        }
    }
    items.forEach((it) => on(it, 'click', () => activate(it.getAttribute('data-tab'))));
    activate('tabPunch');
}

/* ============================================================
 * 4. 时钟
 * ========================================================== */
let clockTimer = 0;
function tickClock() {
    if (App.els.clock) App.els.clock.textContent = new Date().toLocaleTimeString('en-GB', { hour12: false });
}
function startClock() { stopClock(); tickClock(); clockTimer = setInterval(tickClock, 1000); }
function stopClock() { if (clockTimer) { clearInterval(clockTimer); clockTimer = 0; } }

/* ============================================================
 * 5. 事件绑定
 * ========================================================== */
function bindEvents() {
    /* ---- 日历：事件委托 ---- */
    const grid = App.els.calGrid;
    if (grid) {
        grid.addEventListener('click', (e) => {
            var cell = e.target.closest ? e.target.closest('.cal-date') : null;
            if (!cell || !cell.dataset.date) return;
            if (App.batchOt && App.batchOt.mode) {
                OL.toggleBatchOtDate(cell.dataset.date);
            } else {
                Cal.selectDate(util.parseDateKey(cell.dataset.date));
            }
        });
    }

    /* ---- 日历导航 / 视图 ---- */
    on(App.els.collapseCal, 'click', () => Cal.setCalView(!S.calExpanded, false));
    onId('prevMonth', 'click', () => (S.calExpanded ? Cal.changeMonth(-1) : Cal.changeWeek(-1)));
    onId('nextMonth', 'click', () => (S.calExpanded ? Cal.changeMonth(1) : Cal.changeWeek(1)));

    /* ---- 打卡区 ---- */
    on(App.els.shiftSelect, 'change', Cal.changeShift);
    on(App.els.punchBtn, 'click', Cal.smartPunch);
    on(App.els.todayStatsCard, 'click', Cal.toggleTodayDetails);
    on(App.els.todayDetail, 'click', (e) => {
        const makeupBtn = e.target.closest ? e.target.closest('.detail-makeup') : null;
        const delBtn = e.target.closest ? e.target.closest('.detail-del') : null;
        const row = (makeupBtn || delBtn) && (makeupBtn || delBtn).closest('.detail-row');
        if (!row || !row.dataset.key) return;
        e.stopPropagation();
        if (makeupBtn) { Cal.openMakeupModal(S.selected, row.dataset.key); return; }
        if (delBtn) Cal.deleteTodayTime(row.dataset.key);
    });

    /* ---- 补卡：仅一次绑定，避免重复回调 ---- */
    onId('cancelMakeup', 'click', UI.closeMakeupModal);
    onId('cancelMakeup2', 'click', UI.closeMakeupModal);
    onId('confirmMakeup', 'click', Cal.submitMakeup);

    /* ---- 删除确认弹窗 ---- */
    onId('confirmDeleteBtn', 'click', UI.doConfirmedDelete);
    onId('cancelDeleteBtn', 'click', UI.closeConfirmModal);

    /* ---- 设置（全页形式） ---- */
    [['openSettingsBtn', UI.openSettings], ['settingsBackBtn', UI.closeSettings],
     ['openShiftSettingsItem', UI.openShiftSettings], ['openScheduleItem', UI.openScheduleSettings], ['downloadBackupItem', UI.downloadBackup],
     ['shareBackupItem', UI.shareBackup], ['copyDataItem', UI.copyData], ['importFileItem', UI.openImportFromFile], ['openImportItem', UI.openImportModal],
     ['clearDataItem', UI.clearAllData], ['openAboutItem', UI.openAbout], ['targetSettingItem', UI.promptTargetHours],
     ['openCsvExchangeItem', UI.openCsvExchange], ['csvExchangeClose', UI.closeCsvExchange],
     ['csvExportClock', UI.exportClockCsv], ['csvExportOt', UI.exportOtCsv], ['csvExportPayslip', UI.exportPayslipCsv],
     ['csvImportClock', () => UI.openCsvImport('clock')], ['csvImportOt', () => UI.openCsvImport('ot')], ['csvImportPayslip', () => UI.openCsvImport('payslip')]
    ].forEach((p) => onId(p[0], 'click', p[1]));

    /* ---- 清空数据密码验证弹窗 ---- */
    onId('clearPwdClose', 'click', () => UI.closeModal('clearPasswordModal'));
    onId('clearPwdCancel', 'click', () => UI.closeModal('clearPasswordModal'));
    onId('clearPwdConfirm', 'click', UI.executeClearAllData);
    const clearPwdInput = document.getElementById('clearPwdInput');
    on(clearPwdInput, 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); UI.executeClearAllData(); } });

    const calSwitch = document.getElementById('calDefaultSwitch');
    on(calSwitch, 'click', UI.toggleCalDefault);
    on(calSwitch, 'keydown', (e) => {
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); UI.toggleCalDefault(); }
    });

    const leaveCountSwitch = document.getElementById('leaveCountSwitch');
    on(leaveCountSwitch, 'click', UI.toggleLeaveCount);
    on(leaveCountSwitch, 'keydown', (e) => {
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); UI.toggleLeaveCount(); }
    });

    /* ---- WebDAV 云端备份 ---- */
    const WD = App.webdav;
    onId('webdavItem', 'click', () => WD.openConfig());
    onId('webdavClose', 'click', () => UI.closeModal('webdavConfigModal'));
    onId('webdavTest', 'click', () => { WD.onTest(); });
    onId('webdavSave', 'click', () => { WD.onSave(); });
    onId('webdavUpload', 'click', () => { WD.onUpload(); });
    onId('webdavDownload', 'click', () => { WD.onDownload(); });

    /* 自动上传开关：即时生效，不需点「保存配置」 */
    const wdAuto = document.getElementById('webdavAutoUpload');
    if (wdAuto) {
        wdAuto.addEventListener('change', () => {
            WD.setAutoEnabled(wdAuto.checked);
            const t = document.getElementById('webdavAutoTip');
            if (t) t.textContent = WD.autoTipText();
            UI.showToast(wdAuto.checked ? '已开启自动上传' : '已关闭自动上传');
        });
    }
    /* 间隔天数：与开关一样即时生效，不需点「保存配置」——
     * 原生闹钟必须马上改频率，否则用户改完要等下次启动才生效 */
    const wdDays = document.getElementById('webdavAutoDays');
    if (wdDays) {
        wdDays.addEventListener('change', () => {
            const d = WD.setAutoDays(wdDays.value);
            const t = document.getElementById('webdavAutoTip');
            if (t) t.textContent = WD.autoTipText();
            UI.showToast('已改为每 ' + d + ' 天自动备份');
        });
    }
    /* 设置页打开时刷新一次状态文字（上传/恢复完成后返回设置页也能看到最新状态） */
    const wdVal = document.getElementById('webdavVal');
    if (wdVal) WD.refreshStatus();

    /* ---- 班别设置弹窗 ---- */
    onId('shiftSettingsCancel', 'click', UI.closeShiftSettings);
    onId('shiftSettingsClose', 'click', UI.closeShiftSettings);
    onId('shiftSettingsConfirm', 'click', UI.applyShiftSettings);
    onId('shiftSettingsReset', 'click', UI.resetShiftSettingsAction);

    /* ---- 排班周期规则配置 ---- */
    onId('scheduleClose', 'click', UI.closeScheduleSettings);
    onId('scheduleCancel', 'click', UI.closeScheduleSettings);
    onId('scheduleConfirm', 'click', UI.applyScheduleSettings);
    onId('scheduleReset', 'click', UI.resetScheduleSettings);
    onId('scheduleAddDay', 'click', () => {
        App.schedule.cycleAddDay();
        UI.renderScheduleCycle();
        UI.renderSchedulePreview();
        UI.refreshScheduleStatusTag();
    });
    const schSwitch = document.getElementById('scheduleEnableSwitch');
    on(schSwitch, 'click', UI.toggleScheduleEnable);
    on(schSwitch, 'keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); UI.toggleScheduleEnable(); } });
    UI.bindScheduleBaseDate();
    UI.bindScheduleRangeInputs();

    /* ---- 关于 ---- */
    onId('closeAboutBtn', 'click', UI.closeAbout);
    onId('closeAboutBtn2', 'click', UI.closeAbout);
    onId('checkUpdateBtn', 'click', UI.checkForUpdates);
    onId('clearCacheItem', 'click', UI.clearCacheAndReload);

    /* ---- 复制兜底 ---- */
    onId('copyFallbackClose', 'click', UI.closeCopyFallback);
    onId('copyFallbackClose2', 'click', UI.closeCopyFallback);
    onId('copyFallbackRetry', 'click', () => {
        const ta = document.getElementById('copyFallbackText');
        if (!ta) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(ta.value)
                .then(() => UI.showToast('📋 已复制到剪贴板'))
                .catch(() => UI.showToast('❌ 复制失败，请手动长按复制', true));
        } else UI.showToast('❌ 复制失败，请手动长按复制', true);
    });

    /* ---- 工时记录：查询 ---- */
    onId('historyQueryBtn', 'click', () => { St.ensureHistoryRange(); App.invalidate('history'); });

    /* ---- 图表 ---- */
    on(App.els.chartCanvas, 'click', St.showChartTooltip);
    on(App.els.chartCanvas, 'touchstart', St.showChartTooltip, { passive: true });
    onId('chartToggle', 'click', St.toggleChartType);
    onId('chartExport', 'click', St.exportChartPNG);
    onId('chartExport', 'contextmenu', (e) => { e.preventDefault(); St.shareChartImage(); });
    onId('chartCustomApply', 'click', St.applyCustomRange);
    $$('.chart-range-opt').forEach((opt) => on(opt, 'click', () => St.setChartRange(opt.dataset.val)));

    /* ---- 遮罩点击关闭（通用） ---- */
    on(document, 'click', (e) => {
        const mask = e.target.closest && e.target.closest('.modal-mask');
        if (!mask || !mask.classList.contains('show')) return;
        if (e.target !== mask) return;
        if (mask.id === 'confirmModal') { UI.closeConfirmModal(); return; }
        UI.closeModal(mask.id);
    });

    on(window, 'resize', util.debounce(() => App.invalidate('chart'), 200));

    /* ---- 加班登记 ---- */
    /* 注意：必须用箭头函数包一层。直接传 OL.openOvertimeModal 会把 click 事件
     * 对象当作 record 传入，导致弹窗误判为「编辑」态、默认时长联动失效。 */
    onId('openOvertimeBtn', 'click', () => OL.openOvertimeModal(null));
    /* ---- 批量加班 ---- */
    onId('batchOtBtn', 'click', OL.toggleBatchOtMode);
    OL.bindBatchOtDefaults();
    onId('batchOtCancel', 'click', OL.cancelBatchOt);
    onId('batchOtConfirm', 'click', OL.submitBatchOt);

    St.bindCollapse('historyHeader', 'historyBody', 'historySection');
    St.bindCollapse('otHeader', 'otBody', 'overtimeSection');
    St.bindCollapse('leaveHeader', 'leaveBody', 'leaveSection');
    onId('closeOvertimeBtn', 'click', () => UI.closeModal('overtimeModal'));
    onId('cancelOvertimeBtn', 'click', () => UI.closeModal('overtimeModal'));
    onId('confirmOvertimeBtn', 'click', OL.submitOvertime);

    /* 统计页月份切换 */
    /* 统计页月份统一跟随首页月历当前显示月份（S.view），不再单独维护状态 */
    St.renderStatsMonthTitle();
    onId('statsPrevMonth', 'click', () => St.changeStatsMonth(-1));
    onId('statsNextMonth', 'click', () => St.changeStatsMonth(1));

    /* ---- 请假/调休登记 ---- */
    onId('openLeaveBtn', 'click', OL.openLeaveModal);
    onId('deleteOvertimeBtn', 'click', OL.deleteOvertimeFromModal);
    onId('closeLeaveBtn', 'click', () => UI.closeModal('leaveModal'));
    onId('cancelLeaveBtn', 'click', () => UI.closeModal('leaveModal'));
    onId('confirmLeaveBtn', 'click', OL.submitLeave);
    onId('deleteLeaveBtn', 'click', OL.deleteLeaveFromModal);

    $$('.leave-unit-opt').forEach((opt) => on(opt, 'click', () => {
        OL.setLeaveUnit(opt.dataset.unit);
    }));

    /* ---- 统计页加班 / 请假列表：纯展示 ----
     * 统计页以前每行带一个 ✕ 删除按钮、点行还能编辑，
     * 同一件事有两个入口，容易让人在统计页误删。
     * 现在统计页只负责看，动手一律回首页。 */
    /* ---- 请假列表：同上 ---- */

    /* ---- 首页「选中日加班记录」：点行进编辑弹窗 ----
     * 行内不放删除按钮，删除在编辑弹窗里完成（弹窗有「删除」按钮）。
     * 这里只负责「点哪一行 = 改哪一条」，不再有第二个删除入口。 */
    on(document.getElementById('selectedOtList'), 'click', (e) => {
        const row = e.target.closest && e.target.closest('.record-item');
        if (!row) return;
        const rec = S.otData.find((o) => o.id == row.dataset.id);
        if (rec) OL.openOvertimeModal(rec);
    });

    /* ---- 首页「选中日请假记录」：点行进编辑弹窗（与加班同构） ---- */
    on(document.getElementById('selectedLeaveList'), 'click', (e) => {
        const row = e.target.closest && e.target.closest('.record-item');
        if (!row) return;
        const rec = S.leaveData.find((l) => l.id == row.dataset.id);
        if (rec) OL.openLeaveModal(rec);
    });

    /* ---- 工资（全页形式） ---- */
    onId('salarySettingsBtn', 'click', (e) => { e.stopPropagation(); SalUI.openSalarySettings(); });
    onId('salarySettingsBackBtn', 'click', SalUI.closeSalarySettings);
    onId('openSalaryHistoryBtn', 'click', SalUI.toggleSalaryHistorySection);
    onId('saveSchemeBtn', 'click', SalUI.applySalarySettings);
    /* 工资页月份切换 */
    onId('salaryPrevMonth', 'click', () => SalUI.changeSalaryMonth(-1));
    onId('salaryNextMonth', 'click', () => SalUI.changeSalaryMonth(1));

    /* ---- 月加班时数管控 ---- */
    onId('otControlSettingsBtn', 'click', SalUI.openOtControlModal);
    onId('otControlClose', 'click', () => UI.closeModal('otControlModal'));
    onId('otControlCancel', 'click', () => UI.closeModal('otControlModal'));
    onId('otControlSave', 'click', SalUI.saveOtControlSettings);

    onId('salaryCardHeader', 'click', SalUI.toggleSalaryDetail);
    /* ---- 工资条 ---- */
    onId('salaryPayslipBtn', 'click', () => SalUI.togglePayslip(true));
    onId('recordSalaryBtn', 'click', () => SalUI.toggleMonthlySalaryDetail());
    onId('payslipBackBtn', 'click', () => SalUI.togglePayslip(false));
    onId('payslipPrevYear', 'click', () => { SalUI.changePayslipYear(-1); });
    onId('payslipNextYear', 'click', () => { SalUI.changePayslipYear(1); });
    onId('payslipBonusSave', 'click', SalUI.savePayslipBonus);
    onId('payslipBonusDisplay', 'click', SalUI.togglePayslipBonusEdit);
    onId('payslipBonusCancel', 'click', SalUI.cancelPayslipBonusEdit);
    onId('closePayslipMonth', 'click', () => UI.closeModal('payslipMonthModal'));
    onId('cancelPayslipMonth', 'click', () => UI.closeModal('payslipMonthModal'));
    onId('confirmPayslipMonth', 'click', SalUI.savePayslipMonth);
    on(document.getElementById('payslipGrid'), 'click', (e) => {
        var card = e.target.closest && e.target.closest('.payslip-month-card');
        if (card) SalUI.openPayslipMonthModal(parseInt(card.dataset.month));
    });

    on(document.getElementById('salSubsidyEditor'), 'click', (e) => {
        const del = e.target.closest && e.target.closest('.sub-del');
        if (del) {
            const i = +del.dataset.i;
            SalUI.removeSubsidy(i);
            return;
        }
        const add = e.target.closest && e.target.closest('#addSubsidyRow');
        if (add) {
            SalUI.addSubsidyRow();
        }
    });
    /* ---- 扣款编辑器 ---- */
    on(document.getElementById('salDeductEditor'), 'click', (e) => {
        const del = e.target.closest && e.target.closest('.ded-del');
        if (del) {
            const i = +del.dataset.i;
            SalUI.removeDeduct(i);
            return;
        }
        const add = e.target.closest && e.target.closest('#addDeductRow');
        if (add) {
            SalUI.addDeductRow();
        }
    });

    /* ---- 工资方案修改记录：删除 ---- */
    on(document.getElementById('salarySchemeGrid'), 'click', (e) => {
        var delBtn = e.target.closest && e.target.closest('.scheme-card-delete');
        if (delBtn) {
            SalUI.confirmDeleteChangeLog(+delBtn.dataset.id);
            return;
        }
    });

    /* ---- 月工资明细折叠/展开 ---- */
    onId('monthlySalaryHeader', 'click', () => {
        var body = document.getElementById('monthlySalaryBody');
        var arrow = document.getElementById('monthlySalaryArrow');
        if (!body) return;
        var isHidden = body.style.display === 'none';
        body.style.display = isHidden ? 'block' : 'none';
        if (arrow) arrow.textContent = isHidden ? '▾' : '▸';
        if (isHidden) SalUI.renderMonthlySalaryDetail();
    });

    [['overtimeModal', () => UI.closeModal('overtimeModal')],
     ['leaveModal', () => UI.closeModal('leaveModal')],
     ['payslipMonthModal', () => UI.closeModal('payslipMonthModal')]
    ].forEach((p) => onId(p[0], 'click', (e) => { if (e.target === e.currentTarget) p[1](); }));

    App.invalidate('salary');

    /* ---- 输入框聚焦时滚动到可见区域，避让键盘 ---- */
    document.addEventListener('focusin', function(e) {
        var el = e.target;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
            // 延迟执行，等待键盘弹出
            setTimeout(function() {
                var rect = el.getBoundingClientRect();
                var viewportH = window.innerHeight;
                // 如果输入框在视口下半部分，滚动使其可见
                if (rect.bottom > viewportH * 0.5) {
                    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    // 同时检查是否在 modal 内，滚动 modal 内容
                    var modal = el.closest('.modal-content');
                    if (modal) {
                        var modalRect = modal.getBoundingClientRect();
                        var elTop = el.offsetTop;
                        var elH = rect.height;
                        modal.scrollTop = Math.max(0, elTop - modalRect.height / 2 + elH / 2);
                    }
                }
            }, 300);
        }
    });
}

/* ============================================================
 * 6. 初始化
 * ========================================================== */
function init() {
    cacheEls();
    bindEvents();
    // 排班模块初始化（需在 App.state 挂载后、日历渲染前执行）
    if (App.schedule && App.schedule.init) App.schedule.init();
    St.initChartControls();
    startClock();

    if (App.els.todayDetail) App.els.todayDetail.style.display = 'block';
    if (App.els.expandIcon) App.els.expandIcon.textContent = '△';

    /* 仅在「无任何落盘能力」的纯内存模式下提示：原生（Room）与测试回退
     * （localStorage）都具备持久能力，不应告警；纯浏览器预览无 Capacitor
     * 时落内存，刷新即丢，需要提醒用户。 */
    if (!App.store.available) UI.showToast('⚠️ 当前非原生环境，数据不会保存（仅内存）', true);

    Cal.setCalView(S.calExpanded, false);
    initTabbar();
    St.watchChartResize();
    App.invalidate('calendar', 'selected', 'stats', 'tabStats', 'history', 'chart', 'otList', 'leaveList', 'salary');
    UI.loadAboutData();
    UI.refreshDataStatus();
}

/* 启动：先 await 原生 SQLite 灌入内存缓存，再装载内存状态，最后初始化界面与后续任务。 */
async function boot() {
    try {
        await App.store.load();
        App.data.bootstrap();
        init();
        /* 数据已就绪，刷新设置页「数据存储」展示并触发启动期后台任务 */
        UI.refreshDataStatus();
        if (App.webdav && App.webdav.autoUploadOnLaunch) App.webdav.autoUploadOnLaunch();
        UI.autoBackupRemind();
    } catch (e) {
        console.error('[boot]', e);
        const msg = '初始化失败：' + (e && e.message ? e.message : e);
        try { UI.showToast('❌ ' + msg, true); } catch (e2) {}
        try {
            App.invalidate('calendar', 'selected', 'stats', 'tabStats', 'history', 'chart', 'otSummary');
        } catch (e3) {}
        try { St.renderOtSummary(); } catch (e4) {}
    }
}

/* ============================================================
 * 7. 调试桥接
 * ========================================================== */
try {
    window.__app = {
        get state() { return S; },
        get data() { return S.data; },
        get selectedDate() { return S.selected; },
        setSelectedDate(d) { Cal.selectDate(d); },
        monthStats: D.monthStats,
        weekStats: D.weekStats,
        dayHours: D.dayHours,
        durationHours: util.durationHours,
        toDateKey: util.toDateKey,
        refresh: App.invalidate,
        drawChart: () => App.invalidate('chart'),
        storageMode: () => App.store.mode,
        storageLabel: () => App.store.modeLabel,
        backupStatus: UI.backupStatus,
        flush: D.flushData
    };
} catch (e) {}

/* 可见性变化时的时钟与 flush */
on(document, 'visibilitychange', () => {
    if (document.hidden) { stopClock(); D.flushData(); } else startClock();
});
on(window, 'pagehide', () => { D.flushData(); });
on(window, 'beforeunload', () => { D.flushData(); });

/* 启动 */
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

/* 原生安卓：检查「用其他应用打开 .json」传入的待导入数据 */
try { UI.checkNativePendingImport(); } catch (e) {}

})();
