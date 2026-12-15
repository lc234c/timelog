'use strict';
/*!
 * 工时记录 · 03-state.js（状态 + 数据层 + 计算）
 */
(function () {

const { util, store, CONST } = App;
/* 薪资方案查找记忆化的失效版本号，必须在 loadSalarySchemes() 初次调用前初始化 */
let _schemeVer = 0;
const _schemeCache = {};
const { KEY, PUNCH_KEYS, SHIFT_TYPES, SHIFTS_FOR_WORK, DEFAULT_SCHEDULES, TARGET_DEFAULT, TARGET_MIN, TARGET_MAX,
        FLUSH_DELAY, OT_RATE, LEAVE_TYPES, HOLIDAY_DEFAULTS,
        KEY_OT, KEY_LEAVE, KEY_HOLIDAY, KEY_SALARY, KEY_PAYSLIP,
        DAY_HOURS, DEFAULT_SALARY, DAY } = CONST;

/* ============================================================
 * 1. 班别配置辅助
 * ========================================================== */
function buildShiftText(periods) {
    return periods.map((p) => p.start + '~' + p.end).join(' (午休) ');
}
function cloneSchedule(s) {
    return {
        name: s.name, steps: s.steps.slice(), keys: s.keys.slice(), labels: s.labels.slice(),
        periods: s.periods.map((p) => ({ start: p.start, end: p.end })),
        text: buildShiftText(s.periods)
    };
}
function loadShiftSchedules() {
    const out = { day: cloneSchedule(DEFAULT_SCHEDULES.day), night: cloneSchedule(DEFAULT_SCHEDULES.night) };
    const custom = store.readJSON(KEY.shifts, null);
    if (!custom || typeof custom !== 'object') return out;
    SHIFT_TYPES.forEach((t) => {
        const c = custom[t];
        if (!c || !Array.isArray(c.periods)) return;
        const ps = c.periods.filter((p) => p && util.isValidHM(p.start) && util.isValidHM(p.end)).slice(0, 2);
        if (!ps.length) return;
        out[t].periods = ps;
        out[t].text = buildShiftText(ps);
    });
    out._loadedFromStore = true;  // 标记已从 store 加载，防止排班模块覆盖
    return out;
}
function saveShiftSchedules() {
    store.writeJSON(KEY.shifts, {
        day: { periods: App.shifts.day.periods },
        night: { periods: App.shifts.night.periods }
    });
}
function resetShiftSchedules() {
    App.shifts.day = cloneSchedule(DEFAULT_SCHEDULES.day);
    App.shifts.night = cloneSchedule(DEFAULT_SCHEDULES.night);
}

/* ============================================================
 * 2. 数据规范化
 * ========================================================== */
function normalizeShiftType(t) {
    // 兼容排班模块引入的 mid(中班)/rest(休息)；其余归为 day
    if (t === 'mid' || t === 'rest') return t;
    return SHIFT_TYPES.indexOf(t) >= 0 ? t : 'day';
}
function emptyStatus() { return { s1: null, e1: null, s2: null, e2: null }; }
function normalizeData(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.keys(raw).forEach((ds) => {
        if (!util.isValidDateKey(ds)) return;
        const rec = raw[ds];
        if (!rec || typeof rec !== 'object') return;
        const src = rec.status && typeof rec.status === 'object' ? rec.status : rec;
        const status = emptyStatus();
        let any = false;
        PUNCH_KEYS.forEach((k) => {
            const v = src[k];
            if (typeof v === 'string' && util.isValidHMS(v)) { status[k] = v; any = true; }
            else if (typeof v === 'string' && util.isValidHM(v)) { status[k] = v + ':00'; any = true; }
        });
        if (!any) return;
        out[ds] = { shiftType: normalizeShiftType(rec.shiftType), status: status };
    });
    return out;
}

/* ============================================================
 * 3. 初始化状态对象（挂载到 App.state）
 * ========================================================== */
App.shifts = loadShiftSchedules();

const S = {
    data: {},
    selected: util.today(),
    view: { y: 0, m: 0 },
    shiftType: 'day',
    calExpanded: false,
    leaveCountAsPunch: true,
    chart: { type: 'line', range: 'month', customStart: '', customEnd: '' },
    targetHours: TARGET_DEFAULT,
    version: 0,
    statsView: null
};

function loadTargetHours() {
    const v = parseFloat(store.read(KEY.target));
    return (!isNaN(v) && v > 0) ? util.clamp(v, TARGET_MIN, TARGET_MAX) : TARGET_DEFAULT;
}

S.view.y = S.selected.getFullYear();
S.view.m = S.selected.getMonth();

App.state = S;

/* ============================================================
 * 启动装载（v3.9.6）：把原生 SQLite 中已通过 store.load() 灌入内存缓存的数据读回内存状态。
 * 必须在 init() 之前、store.load() 之后调用。
 * 原先的「localStorage 为准 / IndexedDB 兜底」双存储纠错逻辑已移除 ——
 * 现在只有原生 SQLite 一个真相源，不再需要合并/纠错。
 * ============================================================ */
function bootstrap() {
    S.data = normalizeData(store.readJSON(KEY.data, null));
    S.shiftType = normalizeShiftType(store.read(KEY.shiftType));
    S.calExpanded = store.read(KEY.calExpanded) === '1';
    /* 默认开启：只有显式存了 '0' 才关闭 */
    S.leaveCountAsPunch = store.read(KEY.leaveCountAsPunch) !== '0';
    S.targetHours = loadTargetHours();
    S.otData = loadJSON(KEY_OT, []);
    S.leaveData = normalizeLeaveList(loadJSON(KEY_LEAVE, []));
    S.holidayDates = loadHolidayDates();
    S.salaryConfig = loadSalaryConfig();
    S.payslipData = loadPayslipData();
    S.salarySchemes = loadSalarySchemes();
    S.salaryChangeLog = loadSalaryChangeLog();
    S.otControl = loadOTControl();
    App.shifts = loadShiftSchedules();
    S.version++;
}

/* ============================================================
 * 4. 打卡数据层（v3.9.6：原生 SQLite 经 store 同步缓存 + 节流落盘）
 * ========================================================== */
/* 旧架构有「脏键批量写 IndexedDB」的双存储逻辑，已全部移除。
 * markDirty / markAllDirty 仅保留为兼容外部调用点（04-calendar.js）的无副作用桩，
 * 写入经 store 即时落盘，不再需要脏键跟踪。 */
let syncHook = null;

function markDirty(ds) { /* 兼容桩：写入即落盘，无需脏键跟踪 */ }
function markAllDirty() { /* 兼容桩 */ }

function saveData() {
    S.version++;
    store.writeJSON(KEY.data, S.data);
    if (syncHook) { try { syncHook(); } catch (e) {} }
    App.invalidate('dataStatus');
}
function setSyncHook(fn) { syncHook = fn; }
/* 强制立即落盘：app 切后台 / 页面卸载时调用，保证原生 SQLite 不丢数据 */
function flushData() {
    return App.store.flush();
}

/* 兼容旧调用点：数据已在 bootstrap() 中从原生 SQLite 载入内存，
 * 这里仅返回当前状态，不再做双存储合并/纠错。 */
function hydrate() {
    return Promise.resolve({ count: Object.keys(S.data).length, restored: 0 });
}

/* ============================================================
 * 5. 打卡记录 CRUD
 * ========================================================== */
function getRecord(ds) { return S.data[ds] || null; }

function ensureRecord(ds, shiftType) {
    let r = S.data[ds];
    if (!r) {
        r = S.data[ds] = { shiftType: normalizeShiftType(shiftType || S.shiftType), status: emptyStatus() };
    } else if (!r.shiftType) {
        r.shiftType = normalizeShiftType(shiftType || S.shiftType);
    }
    return r;
}
function removeRecord(ds) {
    if (!S.data[ds]) return false;
    delete S.data[ds];
    S.version++;
    store.writeJSON(KEY.data, S.data);
    App.invalidate('dataStatus');
    return true;
}
function replaceAllData(next) {
    S.data = next;
    S.version++;
    store.writeJSON(KEY.data, S.data);
    App.invalidate('dataStatus');
}
function currentRecord() { return getRecord(util.toDateKey(S.selected)); }
function currentStatus() { const r = currentRecord(); return r ? r.status : emptyStatus(); }
function getShift(t) {
    const nt = normalizeShiftType(t || S.shiftType);
    if (App.shifts[nt]) return App.shifts[nt];   // day / night（已初始化）
    // mid(中班)：从排班模块取时段；rest(休息)：退化为白班模板（仅用于显示打卡步骤）
    if (nt === 'mid') {
        const periods = (S.schedule && S.schedule.shifts && S.schedule.shifts.mid && S.schedule.shifts.mid.periods) || [{ start: '14:00', end: '18:00' }];
        return { name: '中班', periods: periods, steps: ['中班上班', '午间下班', '晚间上班', '晚间下班'], keys: PUNCH_KEYS.slice(), labels: ['前半段工时', '后半段工时'] };
    }
    return App.shifts.day;                        // rest 或其他未知 → 白班模板
}

function dayHours(rec) {
    if (!rec) return 0;
    const s = rec.status;
    return util.durationHours(s.s1, s.e1) + util.durationHours(s.s2, s.e2);
}
function punchCount(rec) {
    return PUNCH_KEYS.reduce((n, k) => n + (rec && rec.status[k] ? 1 : 0), 0);
}
function nextSlot(rec) {
    if (!rec) return 0;
    for (let i = 0; i < PUNCH_KEYS.length; i++) if (!rec.status[PUNCH_KEYS[i]]) return i;
    return 4;
}

/* ============================================================
 * 6. 统计缓存
 * ========================================================== */
const memo = { version: -1, map: {} };
function cached(key, compute) {
    if (memo.version !== S.version) { memo.version = S.version; memo.map = {}; }
    if (!(key in memo.map)) memo.map[key] = compute();
    return memo.map[key];
}
/* 统计口径版本号。
 *
 * 月/周统计是记忆化的（cached），缓存键是 'm2026-10' / 'w2026-10-05' 这类。
 * 而「请假是否计入打卡天数」这个开关会改变同一区间的统计结果：
 * 开关开着时整天请假算 1 个出勤日，关掉就不算 —— 天数与平均工时都变。
 *
 * 之前缓存键里没有口径这一维，理论上开关切换后可能复用旧口径的结果。
 * 虽然 toggleLeaveCount 会 bump S.version 让整个缓存失效，但那是「碰巧」兜住的，
 * 不是设计上保证的 —— 只要有任何一条路径改了开关而没 bump version，
 * 界面就会停留在旧口径的数值上（正是用户反馈的「切换开关无变化」）。
 *
 * 所以这里把口径显式编进缓存键：口径一变，键就变，必然重算。
 * 注意口径值必须拼进键里而不是单独一个字段，否则等价于没改。 */
function statsCacheKey(prefix, key) {
    const mode = S.leaveCountAsPunch === false ? 'n' : 'y';
    return prefix + mode + '-' + key;
}
function rangeStats(start, end) {
    let total = 0, days = 0, leaveDays = 0, punched = 0;
    /* 整天请假日算作出勤日，但工时为 0 —— 只进分母不进分子，
     * 平均工时才会如实反映「这天没上班」。开关关掉则退回旧口径。 */
    const countLeave = S.leaveCountAsPunch !== false;
    util.eachDay(start, end, (d) => {
        const ds = util.toDateKey(d);
        const h = dayHours(getRecord(ds));
        if (h > 0) total += h;
        const isLeave = isFullDayLeave(ds);
        /* leaveDays 统计「区间内有多少天是整天请假」。
         *
         * 口径：统计**所有**整天请假的天数，与开关无关。
         * 有打卡记录的那天虽然已经算出勤日，它仍然是一天假 ——
         * 少了它，用户会看到「本月 0 天假」却明明登记了假，反而更困惑。
         *
         * 两个数分开记，不要混：
         *   leaveDays = 区间内的整天请假天数（含已有打卡的）
         *   days      = 实际算作出勤日的天数（受开关影响）
         * 同一天只算一次出勤日：打卡优先，其次才是请假。 */
        if (isLeave) leaveDays++;
        if (punchCount(getRecord(ds)) > 0) {
            days++; punched++;
            return;
        }
        if (isLeave && countLeave) days++;
    });
    return { total: total, days: days, leaveDays: leaveDays, punched: punched };
}
function monthStats() {
    /* 月份口径与统计页统一，以首页月历当前显示的月份（S.view）为准。
     * 此前这里用的是 S.selected，而统计页用 S.view ——
     * 两份状态各走各的时会出现「页面显示 A 月、数字却是 B 月」。
     * 05-stats.js 的 statsMonth() 是同一口径的单一真相源。 */
    const y = S.view.y, m = S.view.m;
    return cached(statsCacheKey('m', y + '-' + m), () => rangeStats(new Date(y, m, 1), new Date(y, m + 1, 0)));
}
function weekStats() {
    const w = util.weekRange(S.selected);
    return cached(statsCacheKey('w', util.toDateKey(w.mon)), () => rangeStats(w.mon, w.sun));
}

/* ============================================================
 * 7. 加班 / 请假 / 节假日 数据（挂载到 App.state）
 * ========================================================== */
function loadJSON(k, fb) {
    const v = store.readJSON(k, null);
    return v == null ? fb : v;
}
function loadHolidayDates() {
    const v = store.readJSON(KEY_HOLIDAY, []);
    return new Set(Array.isArray(v) ? v.filter(util.isValidDateKey) : HOLIDAY_DEFAULTS);
}

S.otData = loadJSON(KEY_OT, []);
S.leaveData = normalizeLeaveList(loadJSON(KEY_LEAVE, []));
S.holidayDates = loadHolidayDates();

/* v3.9.6 起：加班/请假只写原生 SQLite（经 store 节流落盘），
 * 不再有 localStorage + IndexedDB 双存储。以下三个函数即全部持久化逻辑。 */
function saveOT() { store.writeJSON(KEY_OT, S.otData); }
function saveLeave() {
    store.writeJSON(KEY_LEAVE, S.leaveData);
    /* 请假参与打卡天数统计，统计走 memo 缓存（按 S.version 失效）。
     * bump 后缓存才会用新数据重算，否则「加了请假天数不动」像没生效。 */
    S.version++;
}
function saveHolidayDates() { store.writeJSON(KEY_HOLIDAY, Array.from(S.holidayDates)); }

/* ============================================================
 * 8. 加班 CRUD
 * ========================================================== */
function normalizeOT(rec) {
    if (!rec || !util.isValidDateKey(rec.date)) return null;
    const hours = parseFloat(rec.hours);
    if (!(hours > 0)) return null;
    const type = OT_RATE[rec.type] ? rec.type : 'normal';
    return { date: rec.date, type: type, hours: util.round2(hours) };
}
function addOvertime(rec) {
    const r = normalizeOT(rec);
    if (!r) return null;
    // 检查同一天是否已有同类型加班
    var dup = S.otData.find(function(o) { return o.date === r.date && o.type === r.type; });
    if (dup) {
        App.ui.showToast('⚠️ 该日期已存在同类型加班记录，请编辑现有记录', true);
        return null;
    }
    r.id = util.nextRecordId();
    S.otData.push(r);
    saveOT();
    App.invalidate('otList', 'otSummary', 'salary', 'otReminder', 'selected');
    return r;
}
function updateOvertime(id, patch) {
    const target = S.otData.find((o) => o.id == id);
    if (!target) return false;
    if (patch.date !== undefined) target.date = patch.date;
    if (patch.type !== undefined && OT_RATE[patch.type]) target.type = patch.type;
    if (patch.hours !== undefined) {
        const h = parseFloat(patch.hours);
        if (h > 0) target.hours = util.round2(h);
    }
    saveOT();
    App.invalidate('otList', 'otSummary', 'salary', 'otReminder', 'selected');
    return true;
}
function deleteOvertime(id) {
    const i = S.otData.findIndex((x) => x.id == id);
    if (i < 0) return false;
    S.otData.splice(i, 1);
    saveOT();
    App.invalidate('otList', 'otSummary', 'salary', 'otReminder', 'selected');
    return true;
}
function getOtByDate(dateKey) {
    return S.otData.filter((o) => o.date === dateKey);
}
function hasOvertimeOnDay(dateKey) {
    for (let i = 0; i < S.otData.length; i++) if (S.otData[i].date === dateKey) return true;
    return false;
}

/* ============================================================
 * 9. 请假 CRUD
 * ========================================================== */
function normalizeLeave(rec) {
    if (!rec) return null;
    const type = LEAVE_TYPES.some((t) => t.key === rec.type) ? rec.type : 'personal';
    const unit = rec.unit === 'hour' ? 'hour' : 'day';
    /* 用宽松解析：历史数据（WebDAV 同步 / 手工导入）里日期分隔符可能不统一，
     * 严格 parseDateKey 会把这类记录整条判为非法而丢掉。 */
    let start = util.parseDateKeyLoose(rec.start), end = util.parseDateKeyLoose(rec.end);
    if (!start || !end) return null;
    /* 起止颠倒时自动交换（用户可能先填了结束日期）。
     * 注意必须用 let：这里要对 const 声明的绑定重新赋值，
     * 在严格模式下给 const 赋值会直接抛 TypeError。 */
    if (end < start) { const t = start; start = end; end = t; }
    let hours = 0;
    if (unit === 'day') {
        let days = 0;
        util.eachDay(start, end, () => days++);
        hours = util.round2(days * DAY_HOURS);
    } else {
        hours = parseFloat(rec.hours);
        if (!(hours > 0)) return null;
        hours = util.round2(hours);
    }
    return { type: type, start: util.toDateKey(start), end: util.toDateKey(end), unit: unit, hours: hours };
}
function addLeave(rec) {
    const r = normalizeLeave(rec);
    if (!r) return null;
    r.id = util.nextRecordId();
    S.leaveData.push(r);
    saveLeave();
    App.invalidate('leaveList', 'salary', 'tabStats', 'chart', 'selected', 'calendar');
    return r;
}
function updateLeave(id, patch) {
    const target = S.leaveData.find((l) => l.id == id);
    if (!target) return false;
    const candidate = Object.assign({}, target, patch);
    const normalized = normalizeLeave(candidate);
    if (!normalized) return false;
    Object.assign(target, normalized);
    target.id = id;
    saveLeave();
    App.invalidate('leaveList', 'salary', 'tabStats', 'chart', 'selected', 'calendar');
    return true;
}
function deleteLeave(id) {
    const i = S.leaveData.findIndex((x) => x.id == id);
    if (i < 0) return false;
    S.leaveData.splice(i, 1);
    saveLeave();
    App.invalidate('leaveList', 'salary', 'tabStats', 'chart', 'selected', 'calendar');
    return true;
}
function getLeaveByDate(dateKey) {
    return S.leaveData.filter((l) => l.start <= dateKey && l.end >= dateKey);
}
/* 某天是否「整天请假」。
 *
 * 这是打卡天数的关键判据，必须和小时制请假严格区分开：
 *   - 按天登记（unit==='day'）→ 那天没打卡，本就该算一个出勤日，
 *     只是没工时。不算进天数的话，请一次长假会让平均工时虚高，
 *     因为「没上班的天」被当成了「不存在」。
 *   - 按小时登记（unit==='hour'）→ 那天通常仍有打卡记录，
 *     已经由 dayHours>0 分支计入，这里再算就是重复计数。
 *
 * 用 !== 'hour' 而不是 === 'day'：早期版本的请假记录没有 unit 字段
 * （那时只有「按天」一种填法），按天语义兜底更稳妥。
 *
 * 日期用宽松解析（util.normDateKey）而不是严格的 isValidDateKey：
 * 历史数据（WebDAV 同步 / 手工导入）里出现过 2026/10/07 这类分隔符，
 * 严格校验会把它整条判为非法 → 整天请假被漏计 → 开关看起来"没生效"。
 */
function isFullDayLeave(dateKey) {
    if (!Array.isArray(S.leaveData)) return false;
    return S.leaveData.some((l) => {
        if (!l || l.unit === 'hour') return false;
        const s = util.normDateKey(l.start), e = util.normDateKey(l.end);
        if (!s || !e) return false;
        return s <= dateKey && e >= dateKey;
    });
}
function getLeaveTypeName(type) {
    const t = LEAVE_TYPES.find((x) => x.key === type);
    return t ? t.name : type;
}
/* 批量归一请假记录（启动加载 / 导入 / IDB 恢复共用）。
 *
 * 与 normalizeLeave 的区别：这里绝不丢数据。
 * 归一失败（日期完全无法解析、小时制缺时长等）的记录原样保留，
 * 避免历史数据在升级后被静默删除 —— 丢数据比不归一严重得多。
 * 保留的脏记录在统计里会被 isFullDayLeave / rangeLeaveDeduction 跳过，
 * 但仍能在列表里看到并编辑。 */
function normalizeLeaveList(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    list.forEach((l) => {
        if (!l || typeof l !== 'object') return;
        const r = normalizeLeave(l);
        if (r) {
            r.id = l.id;
            out.push(r);
            return;
        }
        const raw = Object.assign({}, l);
        /* 至少把日期分隔符统一，unit 缺失时按天兜底 */
        if (raw.unit !== 'hour') raw.unit = 'day';
        const s = util.normDateKey(raw.start), e = util.normDateKey(raw.end);
        if (s) raw.start = s;
        if (e) raw.end = e;
        out.push(raw);
    });
    return out;
}

/* ============================================================
 * 10. 工资配置（挂载到 App.state）
 * ========================================================== */
function loadSalaryConfig() {
    const v = store.readJSON(KEY_SALARY, null);
    const subsidies = (v && Array.isArray(v.subsidies) && v.subsidies.length)
        ? v.subsidies.map((s) => ({ name: s && s.name, amount: s && s.amount }))
        : DEFAULT_SALARY.subsidies.map((s) => ({ name: s.name, amount: s.amount }));
    const customDeductions = (v && Array.isArray(v.customDeductions) && v.customDeductions.length)
        ? v.customDeductions.map((s) => ({ name: s && s.name, amount: s && s.amount }))
        : [];
    const cfg = Object.assign({}, DEFAULT_SALARY, v || {}, { subsidies: subsidies, customDeductions: customDeductions });
    if (v && v.socialInsurance !== undefined && v.housingFund === undefined) {
        const total = v.socialInsurance || 0;
        cfg.socialInsurance = Math.round(total * 0.6);
        cfg.housingFund = total - cfg.socialInsurance;
    }
    return cfg;
}
function saveSalaryConfig() { store.writeJSON(KEY_SALARY, S.salaryConfig); }
function resetSalaryConfig() {
    store.remove(KEY_SALARY);
    S.salaryConfig = loadSalaryConfig();
    saveSalaryConfig();
}

function loadPayslipData() {
    return store.readJSON(KEY_PAYSLIP, {}) || {};
}
function savePayslipData() {
    store.writeJSON(KEY_PAYSLIP, S.payslipData);
}

S.salaryConfig = loadSalaryConfig();
S.payslipData = loadPayslipData();

/* 历史薪资方案库（兼容旧数据） */
function loadSalarySchemes() {
    _schemeVer++;  // 方案来源变更，使按月查找记忆化失效
    return store.readJSON(KEY.salarySchemes, {}) || {};
}
function saveSalarySchemes() {
    _schemeVer++;  // 方案写入（可能新增/覆盖某月快照），使记忆化失效
    store.writeJSON(KEY.salarySchemes, S.salarySchemes);
}
S.salarySchemes = loadSalarySchemes();

/* 工资设置修改记录日志 */
function loadSalaryChangeLog() {
    return store.readJSON(KEY.salaryChangeLog, []) || [];
}
function saveSalaryChangeLog() {
    store.writeJSON(KEY.salaryChangeLog, S.salaryChangeLog);
}
S.salaryChangeLog = loadSalaryChangeLog();

/* ============================================================
 * 10.4 月加班时数管控（按月独立配置，原生 SQLite 持久化）
 * ========================================================== */
function loadOTControl() {
    return store.readJSON(KEY.otControl, {}) || {};
}
function saveOTControl() {
    store.writeJSON(KEY.otControl, S.otControl);
}
/* 读取某月已保存的管控配置；未设置返回 null */
function getOTControlForMonth(y, m) {
    var k = monthKey(y, m);
    return (S.otControl && S.otControl[k]) ? S.otControl[k] : null;
}
/* 保存某月管控配置（上限支持 0），立即落盘原生 SQLite */
function saveOTControlForMonth(y, m, limits) {
    if (!S.otControl) S.otControl = {};
    var k = monthKey(y, m);
    S.otControl[k] = {
        b1: util.round2(parseFloat(limits.b1) || 0),
        b2: util.round2(parseFloat(limits.b2) || 0),
        /* 专案额度：第三档。老配置没有这个键时按 0 处理，
         * 这样升级后原有月份的管控额度不会凭空多出一截。 */
        b3: util.round2(parseFloat(limits.b3) || 0),
        updatedAt: Date.now()
    };
    saveOTControl();
}
/* 纯计算：阶梯/累进式加班管控（第一批用完自动转第二批，再用专案，再超即超额）。
 * 当月总加班总工时先占第一批，超出部分自动转入第二批，再超出转入专案额度；
 * 三档构成连续累计额度池：累计阈值 cum1=b1、cum2=b1+b2、cum3=b1+b2+b3。
 * 每批 used = 实际占用该批的工时；remaining = 该批上限 - used；
 * cum = 该批被突破的累计阈值（供渲染判定阶梯状态）。未配置（cfg 为 null）返回 null。 */
function computeOtControl(total, cfg) {
    if (!cfg) return null;
    var b1 = cfg.b1 || 0, b2 = cfg.b2 || 0, b3 = cfg.b3 || 0;
    var t = Math.max(0, util.round2(total || 0));
    var used1 = Math.min(t, b1);
    var used2 = Math.max(0, Math.min(t - b1, b2));
    var used3 = Math.max(0, Math.min(t - b1 - b2, b3));
    return [
        { limit: b1, used: util.round2(used1), remaining: util.round2(b1 - used1), cum: b1 },
        { limit: b2, used: util.round2(used2), remaining: util.round2(b2 - used2), cum: b1 + b2 },
        { limit: b3, used: util.round2(used3), remaining: util.round2(b3 - used3), cum: b1 + b2 + b3 }
    ];
}
S.otControl = loadOTControl();

/* ============================================================
 * 10.5 按月薪资配置查找（版本继承机制）
 * ========================================================== */
/* 生成 YYYY-MM 格式月份键 */
function monthKey(y, m) {
    return y + '-' + util.pad2(m + 1);
}

/* 查找结果记忆化：工资/加班渲染每次会多次调用本函数并内部排序，
 * 用「方案版本号」作失效键，方案变更即清空，避免重复遍历与排序。
 * （_schemeVer / _schemeCache 已在本文件顶部声明并初始化） */
function getSalaryConfigForMonth(y, m) {
    var target = monthKey(y, m);
    var ck = target + '#' + _schemeVer;
    if (ck in _schemeCache) return _schemeCache[ck];
    var result = null;
    if (S.salarySchemes && S.salarySchemes[target]) {
        result = S.salarySchemes[target];
    }
    // 向上寻找最近且早于等于该月的版本
    if (!result && S.salarySchemes) {
        var keys = Object.keys(S.salarySchemes).filter(function(k) {
            return k <= target;
        });
        if (keys.length > 0) {
            keys.sort(function(a, b) { return b.localeCompare(a); });
            result = S.salarySchemes[keys[0]];
        }
    }
    // 回退到当前默认配置
    if (!result) result = S.salaryConfig;
    _schemeCache[ck] = result;
    return result;
}

/* 保存某月薪资配置快照 */
function saveSalarySchemeForMonth(y, m, config) {
    if (!S.salarySchemes) S.salarySchemes = {};
    var key = monthKey(y, m);
    S.salarySchemes[key] = Object.assign({}, config, { effectiveMonth: key, updatedAt: Date.now() });
    saveSalarySchemes();
}

/* 获取已保存的月份列表（倒序） */
function getSortedSchemeMonths() {
    if (!S.salarySchemes) return [];
    return Object.keys(S.salarySchemes).sort(function(a, b) { return b.localeCompare(a); });
}

/* ============================================================
 * 11. 工资计算
 * ========================================================== */
function hourlyWage(cfg) {
    var c = cfg || S.salaryConfig;
    return c.baseSalary / c.workDaysPerMonth / DAY_HOURS;
}

function rateForDate(ds) {
    if (S.holidayDates.has(ds)) return OT_RATE.holiday;
    const d = util.parseDateKey(ds);
    if (!d) return OT_RATE.normal;
    const w = d.getDay();
    if (w === 0 || w === 6) return OT_RATE.weekend;
    return OT_RATE.normal;
}

function dayOvertimePay(ds, cfg) {
    var hw = hourlyWage(cfg);
    let pay = 0;
    S.otData.forEach((o) => {
        if (o.date !== ds) return;
        pay += o.hours * hw * OT_RATE[o.type];
    });
    return util.round2(pay);
}

function rangeOvertime(start, end, cfg) {
    var c = cfg || S.salaryConfig;
    var hw = hourlyWage(c);
    const r = { normal: 0, weekend: 0, holiday: 0, totalHours: 0, totalPay: 0 };
    const s = util.toDateKey(start), e = util.toDateKey(end);
    S.otData.forEach((o) => {
        if (!util.isValidDateKey(o.date)) return;
        if (o.date < s || o.date > e) return;
        r[o.type] = (r[o.type] || 0) + o.hours;
        r.totalHours += o.hours;
    });
    r.totalPay = util.round2(
        r.normal * OT_RATE.normal +
        r.weekend * OT_RATE.weekend +
        r.holiday * OT_RATE.holiday
    ) * hw;
    r.normal = util.round2(r.normal);
    r.weekend = util.round2(r.weekend);
    r.holiday = util.round2(r.holiday);
    r.totalHours = util.round2(r.totalHours);
    r.totalPay = util.round2(r.totalPay);
    return r;
}

function rangeLeaveDeduction(start, end, cfg) {
    var c = cfg || S.salaryConfig;
    var hw = hourlyWage(c);
    let hours = 0;
    const s = util.toDateKey(start), e = util.toDateKey(end);
    S.leaveData.forEach((l) => {
        if (!util.isValidDateKey(l.start) || !util.isValidDateKey(l.end)) return;
        if (l.end < s || l.start > e) return;
        const lt = LEAVE_TYPES.find((t) => t.key === l.type);
        if (lt && lt.deduct === false) return;
        hours += l.hours;
    });
    return util.round2(hw * hours);
}

function rangeSubsidy(start, end, cfg) {
    var c = cfg || S.salaryConfig;
    // 补贴为「按月固定金额」，不随自然月天数缩放。
    // 旧逻辑按 (自然月天数 / 计薪天数) 放大，导致当月工资补贴虚高、收入合计与各补贴项之和对不上。
    let total = 0;
    (c.subsidies || []).forEach((s) => { total += parseFloat(s.amount) || 0; });
    return util.round2(total);
}

function calcNightAllowance(start, end, cfg) {
    var c = cfg || S.salaryConfig;
    var rate = c.nightAllowance || 0;
    if (rate <= 0) return 0;
    var count = 0;
    var s = util.toDateKey(start), e = util.toDateKey(end);
    Object.keys(S.data).forEach(function(ds) {
        if (ds < s || ds > e) return;
        var rec = S.data[ds];
        if (rec && rec.shiftType === 'night' && punchCount(rec) > 0) count++;
    });
    return util.round2(count * rate);
}

function calcSalary(start, end) {
    // 根据月份获取生效配置（版本继承机制）
    var y = start.getFullYear(), m = start.getMonth();
    var cfg = getSalaryConfigForMonth(y, m);
    const ot = rangeOvertime(start, end, cfg);
    const leave = rangeLeaveDeduction(start, end, cfg);
    const subsidy = rangeSubsidy(start, end, cfg);
    const base = cfg.baseSalary;
    const socialIns = cfg.socialInsurance || 0;
    const housingFund = cfg.housingFund || 0;
    const nightAllowance = calcNightAllowance(start, end, cfg);
    const customDeduction = (cfg.customDeductions || []).reduce(function(sum, d) { return sum + (parseFloat(d.amount) || 0); }, 0);
    const gross = base + ot.totalPay + subsidy + nightAllowance;
    const net = util.round2(gross - socialIns - housingFund - customDeduction - leave);
    return {
        base: base, otPay: ot.totalPay, subsidy: subsidy, nightAllowance: nightAllowance,
        socialInsurance: socialIns, housingFund: housingFund, customDeduction: customDeduction,
        leaveDeduction: leave, gross: util.round2(gross), net: net, ot: ot, hourly: hourlyWage(cfg),
        configMonth: cfg.effectiveMonth || monthKey(y, m)
    };
}

function calcOtPay(start, end, cfg) {
    return rangeOvertime(start, end, cfg).totalPay;
}
function calcLeaveDeduct(start, end, cfg) {
    return rangeLeaveDeduction(start, end, cfg);
}
function calcPayslip(year) {
    const yearKey = String(year);
    const yearData = S.payslipData[yearKey] || {};
    return yearData;
}

/* ============================================================
 * 12. 目标工时
 * ========================================================== */
function saveTargetHours(v) {
    const nv = util.clamp(parseFloat(v) || TARGET_DEFAULT, TARGET_MIN, TARGET_MAX);
    S.targetHours = nv;
    store.write(KEY.target, String(nv));
    return nv;
}
function resetTargetHours() {
    store.remove(KEY.target);
    S.targetHours = loadTargetHours();
    store.write(KEY.target, String(S.targetHours));
}

/* ============================================================
 * 13. 导出到 App 命名空间
 * ========================================================== */
App.data = {
    // 打卡数据
    normalizeData: normalizeData,
    normalizeShiftType: normalizeShiftType,
    emptyStatus: emptyStatus,
    markDirty: markDirty,
    markAllDirty: markAllDirty,
    saveData: saveData,
    setSyncHook: setSyncHook,
    flushData: flushData,
    bootstrap: bootstrap,
    hydrate: hydrate,
    getRecord: getRecord,
    ensureRecord: ensureRecord,
    removeRecord: removeRecord,
    replaceAllData: replaceAllData,
    currentRecord: currentRecord,
    currentStatus: currentStatus,
    getShift: getShift,
    dayHours: dayHours,
    punchCount: punchCount,
    nextSlot: nextSlot,
    cached: cached,
    rangeStats: rangeStats,
    monthStats: monthStats,
    weekStats: weekStats,

    // 班别配置
    saveShiftSchedules: saveShiftSchedules,
    resetShiftSchedules: resetShiftSchedules,
    buildShiftText: buildShiftText,
    cloneSchedule: cloneSchedule,

    // 目标工时
    saveTargetHours: saveTargetHours,
    resetTargetHours: resetTargetHours,

    // 节假日
    saveHolidayDates: saveHolidayDates,

    // 加班
    addOvertime: addOvertime,
    updateOvertime: updateOvertime,
    deleteOvertime: deleteOvertime,
    normalizeOT: normalizeOT,
    getOtByDate: getOtByDate,
    hasOvertimeOnDay: hasOvertimeOnDay,
    rangeOvertime: rangeOvertime,
    dayOvertimePay: dayOvertimePay,
    rateForDate: rateForDate,

    // 请假
    addLeave: addLeave,
    updateLeave: updateLeave,
    deleteLeave: deleteLeave,
    normalizeLeave: normalizeLeave,
    normalizeLeaveList: normalizeLeaveList,
    getLeaveByDate: getLeaveByDate,
    isFullDayLeave: isFullDayLeave,
    getLeaveTypeName: getLeaveTypeName,
    rangeLeaveDeduction: rangeLeaveDeduction,

    // 加班/请假（v3.9.6 起只写原生 SQLite，无双存储 flush）
    saveOT: saveOT,
    saveLeave: saveLeave,

    // 工资
    saveSalaryConfig: saveSalaryConfig,
    resetSalaryConfig: resetSalaryConfig,
    savePayslipData: savePayslipData,
    saveSalarySchemes: saveSalarySchemes,
    saveSalaryChangeLog: saveSalaryChangeLog,
    getSalaryConfigForMonth: getSalaryConfigForMonth,
    saveSalarySchemeForMonth: saveSalarySchemeForMonth,
    getSortedSchemeMonths: getSortedSchemeMonths,
    monthKey: monthKey,

    // 月加班时数管控
    loadOTControl: loadOTControl,
    saveOTControl: saveOTControl,
    getOTControlForMonth: getOTControlForMonth,
    saveOTControlForMonth: saveOTControlForMonth,
    computeOtControl: computeOtControl
};

App.salary = {
    hourlyWage: hourlyWage,
    calcSalary: calcSalary,
    calcOtPay: calcOtPay,
    calcLeaveDeduct: calcLeaveDeduct,
    calcPayslip: calcPayslip,
    calcNightAllowance: calcNightAllowance,
    rangeOvertime: rangeOvertime,
    rangeLeaveDeduction: rangeLeaveDeduction,
    rangeSubsidy: rangeSubsidy,
    getLeaveTypeName: getLeaveTypeName,
    getSalaryConfigForMonth: getSalaryConfigForMonth,
    saveSalarySchemeForMonth: saveSalarySchemeForMonth,
    getSortedSchemeMonths: getSortedSchemeMonths,
    monthKey: monthKey
};

/* 兼容桩：v3.9.6 起写入经 store 即时落盘，无需显式标记脏键 */
App._markOtDirty = function () {};

})();
