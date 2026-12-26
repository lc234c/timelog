'use strict';
/*!
 * 工时记录 · 01-core.js（常量 + 工具函数）
 */
(function () {

/* ============================================================
 * 1. 常量
 * ========================================================== */
const CONST = {};

CONST.KEY = {
    data: 'attendanceData',
    shifts: 'shiftSchedules',
    shiftType: 'defaultShiftType',
    calExpanded: 'calendarDefaultExpanded',
    target: 'chartTargetHours',
    backupAt: 'lastBackupRemind',
    backupCount: 'lastBackupCount',
    schedule: 'scheduleRule',
    salarySchemes: 'salarySchemes',
    salaryChangeLog: 'salaryChangeLog',
    otControl: 'otControl',
    webdav: 'webdavConfig',
    /* 自动上传开关独立存储：不放进 webdavConfig 里，
     * 因为 readForm() 保存时只挑表单字段，会把配置里的额外键覆盖掉。 */
    webdavAuto: 'webdavAutoUpload',
    /* 上次「成功自动上传」的时间戳（毫秒）。跨启动持久化，是时间闸门的依据。
     * 只记自动上传，手动点上传不写入 —— 用户主动传过不代表他想关掉自动。 */
    webdavLastAuto: 'webdavLastAutoAt',
    /* 后台闹钟的间隔天数。与自动上传开关分开存，因为两者含义不同：
     * 开关管「要不要自动」，天数管「多久自动」。 */
    webdavDays: 'webdavAutoDays',
    /* 最近一次「成功同步」的时间戳与方向（upload / download）。
     * 与 webdavLastAuto 分开：那个只记自动上传，供时间闸门用；
     * 这个是给用户看的「上次同步时间」，手动上传 / 恢复都要计入。
     * 少了它，设置页在重启后会退回「已配置，尚未同步」，
     * 明明云端是最新的却显示没同步过 —— 用户会以为备份丢了。 */
    webdavLastSync: 'webdavLastSync',
    /* 整天请假是否计入「打卡天数」。默认开启（存 '0' 才算关闭）。
     * 只影响统计口径，不影响请假记录本身，也不影响工资扣减。 */
    leaveCountAsPunch: 'leaveCountAsPunch'
};

/* 注：自 v3.9.6 起，所有持久化数据改由原生 SQLite（Room）的 KV 表承载，
 * 不再使用 WebView 内的 localStorage / IndexedDB，故 IDB_* 常量已移除。 */
CONST.BACKUP_THRESHOLD = 10;

/* WebDAV 自动上传：默认开启。
 *
 * 两层机制，各管一段：
 *  1) 前台时间闸门 —— 距上次成功上传超过阈值、或云端从未同步过（打开 App 兜底）就传。
 *     打卡时也会检查，用户每天开好几次 App 都能覆盖到。
 *  2) 后台原生闹钟 —— Android 会冻结 WebView 的 JS 定时器，setInterval 在后台
 *     根本不会跑，所以真正的「到点自动传」必须由原生 AlarmManager 接管
 *     （见 AutoBackupScheduler.java / AutoUploadReceiver.java）。
 *
 * 为什么前台用「时间间隔」而不是「累计打卡次数」：
 *   打卡次数只在单次运行内累计，若用户每天开三次 App 每次只打一次卡，
 *   计数永远到不了阈值，自动上传形同虚设。时间阈值跨启动有效，
 *   且 lastAutoAt 落盘持久化，重开 App 不会把闸门重置。
 *
 * 单位用「天」：用户日常关注的是「几天没备份了」，而不是「几小时」。
 * 闹钟侧与 JS 侧共用同一个 DAY_MS，避免两处换算出错。 */
CONST.AUTO_UPLOAD_DEFAULT = true;
CONST.DAY_MS = 24 * 60 * 60 * 1000;
CONST.AUTO_UPLOAD_INTERVAL_MS = CONST.DAY_MS;      // 默认 1 天
/* 前后台闸门要比闹钟密：闹钟可能被 ROM 延迟，前台多检查几次更保险 */
CONST.AUTO_UPLOAD_MIN_DAYS = 1;
CONST.AUTO_UPLOAD_MAX_DAYS = 30;
CONST.AUTO_UPLOAD_DAY_CHOICES = [1, 2, 3, 5, 7, 15, 30];

CONST.PUNCH_KEYS = ['s1', 'e1', 's2', 'e2'];
CONST.RE_HM = /^([01]\d|2[0-3]):[0-5]\d$/;
CONST.RE_HMS = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;
CONST.RE_DATE = /^\d{4}-\d{2}-\d{2}$/;

CONST.FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif';
CONST.C = {
    primary: '#4a90e2', success: '#34c759', grid: '#eef0f3',
    axis: '#a8a8ae', tip: '#8e8e93', text: '#1c1c1e'
};
/* 打卡按钮颜色：由 CSS 类控制（浅色/深色主题自动适配），与 init 中的 STEP 顺序一一对应 */
CONST.PUNCH_COLOR_CLASS = ['punch-blue', 'punch-orange', 'punch-green', 'punch-green', 'punch-disabled'];

CONST.TARGET_DEFAULT = 6;
CONST.TARGET_MIN = 0.5;
CONST.TARGET_MAX = 24;
CONST.EXPORT_W = 720;
CONST.EXPORT_H = 420;
CONST.DAY = 86400000;

CONST.DEFAULT_SCHEDULES = {
    day: {
        name: '白班',
        periods: [{ start: '08:00', end: '12:00' }, { start: '13:30', end: '17:30' }],
        steps: ['上午上班', '上午下班', '下午上班', '下午下班'],
        keys: ['s1', 'e1', 's2', 'e2'],
        labels: ['上午工时', '下午工时']
    },
    night: {
        name: '夜班',
        periods: [{ start: '19:30', end: '23:59' }, { start: '00:00', end: '05:00' }],
        steps: ['夜班上班', '午夜下班', '凌晨上班', '凌晨下班'],
        keys: ['s1', 'e1', 's2', 'e2'],
        labels: ['前半段工时', '后半段工时']
    },
    /* 注：'mid'(中班) 时段与 'rest'(休息) 由排班模块（10-schedule.js）管理，
     *  此处保留 day/night 供既有工时计算逻辑使用；SHIFTS_FOR_WORK 为可打卡班次。 */
};
CONST.SHIFT_TYPES = ['day', 'night'];
CONST.SHIFTS_FOR_WORK = ['day', 'mid', 'night'];  // 可打卡班次（含中班）
CONST.SHIFT_REST = 'rest';                         // 休息标记

/* 加班/请假/工资相关常量 */
CONST.OT_RATE = { normal: 1.5, weekend: 2, holiday: 3 };
CONST.OT_NAME = { normal: 'G1 · 平时 1.5×', weekend: 'G2 · 周休日 2×', holiday: 'G3 · 节假日 3×' };
/* 加班登记弹窗的默认时长（小时）：G1 平时 2h，G2 周休日 / G3 节假日 10h */
CONST.OT_DEFAULT_HOURS = { normal: 2, weekend: 10, holiday: 10 };

CONST.LEAVE_TYPES = [
    { key: 'personal', name: '事假', deduct: true },
    { key: 'sick', name: '病假', deduct: true },
    { key: 'annual', name: '年休假', deduct: false },
    { key: 'other', name: '其他', deduct: true }
];
CONST.HOLIDAY_DEFAULTS = [];

CONST.KEY_OT = 'otData';
CONST.KEY_LEAVE = 'leaveData';
CONST.KEY_HOLIDAY = 'holidayDates';
CONST.KEY_SALARY = 'salaryConfig';
CONST.KEY_PAYSLIP = 'payslipData';
CONST.DAY_HOURS = 8;

CONST.DEFAULT_SALARY = {
    baseSalary: 6000,
    subsidies: [{ name: '餐补', amount: 300 }],
    customDeductions: [],
    socialInsurance: 400,
    housingFund: 200,
    nightAllowance: 30,
    workDaysPerMonth: 21.75
};

CONST.FLUSH_DELAY = 200;

/* ============================================================
 * 2. 工具函数
 * ========================================================== */
const util = {};

util.pad2 = (n) => String(n).padStart(2, '0');
util.$ = (sel, root) => (root || document).querySelector(sel);
util.$$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));

util.toDateKey = function (d) {
    return d.getFullYear() + '-' + util.pad2(d.getMonth() + 1) + '-' + util.pad2(d.getDate());
};
util.parseDateKey = function (s) {
    if (typeof s !== 'string') return null;
    const m = s.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) return null;
    const y = +m[1], mo = +m[2], day = +m[3];
    const d = new Date(y, mo - 1, day);
    if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== day) return null;
    return d;
};
/* 宽松日期解析：兼容历史数据里的 2026/10/07、2026.10.7、2026-10-7 等写法。
 *
 * 背景：早期版本的请假记录由 WebDAV 同步或手工导入写入，日期分隔符不统一。
 * 严格版 isValidDateKey 只认 YYYY-MM-DD，会把这些记录判为非法，
 * 导致「整天请假」在打卡天数里被整条漏掉 —— 表现就是开关像是没生效。
 * 归一后统一转成标准 YYYY-MM-DD。 */
util.parseDateKeyLoose = function (s) {
    if (s instanceof Date) return isNaN(s.getTime()) ? null : util.startOfDay(s);
    if (typeof s !== 'string') return null;
    const t = s.trim();
    if (!t) return null;
    const m = t.match(/^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/);
    if (!m) return null;
    return util.parseDateKey(m[1] + '-' + util.pad2(+m[2]) + '-' + util.pad2(+m[3]));
};
/* 宽松日期归一为标准 YYYY-MM-DD；无法解析返回空串 */
util.normDateKey = function (s) {
    const d = util.parseDateKeyLoose(s);
    return d ? util.toDateKey(d) : '';
};
util.startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
util.addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
util.today = () => util.startOfDay(new Date());
util.isSameDay = (a, b) => a && b && util.startOfDay(a).getTime() === util.startOfDay(b).getTime();
util.toTimeStr = (d) => util.pad2(d.getHours()) + ':' + util.pad2(d.getMinutes()) + ':' + util.pad2(d.getSeconds());

util.timeToSec = function (s) {
    const p = String(s || '').split(':');
    return (+(p[0] || 0)) * 3600 + (+(p[1] || 0)) * 60 + (+(p[2] || 0));
};
util.isValidHM = (s) => CONST.RE_HM.test(String(s || ''));
util.isValidHMS = (s) => CONST.RE_HMS.test(String(s || ''));
util.isValidDateKey = (s) => CONST.RE_DATE.test(String(s || '')) && !!util.parseDateKey(s);
util.clamp = (v, min, max) => Math.min(max, Math.max(min, v));

util.esc = function (s) {
    return (s == null ? '' : String(s)).replace(/[&<>"']/g, (c) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
};
util.debounce = function (fn, ms) {
    let t = 0;
    return function () {
        const ctx = this, args = arguments;
        clearTimeout(t);
        t = setTimeout(() => fn.apply(ctx, args), ms);
    };
};
util.weekRange = function (d) {
    const base = util.startOfDay(d), w = base.getDay() || 7;
    const mon = util.addDays(base, 1 - w), sun = util.addDays(mon, 6);
    sun.setHours(23, 59, 59, 999);
    return { mon: mon, sun: sun };
};
util.eachDay = function (start, end, fn) {
    for (let d = util.startOfDay(start); d.getTime() <= util.startOfDay(end).getTime(); d = util.addDays(d, 1)) fn(d);
};
util.durationHours = function (a, b) {
    if (!a || !b) return 0;
    let s = util.timeToSec(b) - util.timeToSec(a);
    if (s < 0) s += CONST.DAY / 1000;
    return s / 3600;
};
/* 判断时间 hm 是否落在任一排班时段内。
 * 时段分两种：
 *  - 普通时段   start <= end ：直接区间比较，如 08:00-12:00
 *  - 跨零点时段 start >  end ：如 19:30-00:30，表示当晚到次日凌晨，命中两段之一即可
 *    （hm >= start 晚间部分，或 hm <= end 次日凌晨部分）
 * 旧实现仅用字符串比较，跨零点时段永远判为 false，导致夜班时段内打卡仍弹「不在排班时段内」。 */
util.inPeriods = (periods, hm) => {
  if (!periods || !periods.length || !hm) return false;
  return periods.some((p) => {
    if (!p || !p.start || !p.end) return false;
    return p.start <= p.end
      ? (hm >= p.start && hm <= p.end)
      : (hm >= p.start || hm <= p.end);
  });
};
util.round2 = (n) => Math.round((n || 0) * 100) / 100;

/* 工时格式化：最多两位小数，且不做整数化。
 *
 * 为什么不用 toFixed(0) 或 toFixed(1)：
 *   - toFixed(0) 是四舍五入，「还剩 12.5h」会显示成「12h」，
 *     用户据此判断还能加多少班会算错。
 *   - toFixed(1) 会把 12.30 显示成 12.3、把 12.00 显示成 12.0，
 *     位数不统一反而显得随意。
 * 所以：整数就显示整数，有小数就保留真实的最多两位。
 */
util.fmtHours = (n) => {
    const v = Math.round((n || 0) * 100) / 100;
    if (Math.abs(v - Math.round(v)) < 0.005) return String(Math.round(v));
    return String(v);
};

/* 加班/请假记录 ID：Date.now()*1000 + 计数器，避免同毫秒冲突 */
let _idSeq = 0;
util.nextRecordId = function () { return Date.now() * 1000 + (_idSeq = (_idSeq + 1) % 1000); };

util.isWorkday = (d) => { const w = d.getDay(); return w !== 0 && w !== 6; };

util.defaultOtType = function (dateKey) {
    if (!dateKey) return 'normal';
    const ds = util.parseDateKey(dateKey);
    if (!ds) return 'normal';
    if (App.state.holidayDates.has(dateKey)) return 'holiday';
    const w = ds.getDay();
    if (w === 0 || w === 6) return 'weekend';
    return 'normal';
};
util.rateColor = function (t) { return t === 'holiday' ? '#ff3b30' : (t === 'weekend' ? '#ff9500' : '#4a90e2'); };

/* ============================================================
 * 3. 渲染调度系统（基础设施，前置定义供所有模块注册）
 * ========================================================== */
const renderFns = {};   // 注册的渲染函数表
const dirtyMap = {};    // 待渲染标记

/* 渲染调度：rAF + 定时器双保险
 *
 * 为什么不能只靠 requestAnimationFrame：
 *   Android WebView 在若干状态下会暂停 rAF（WebView 不可见、
 *   页面处于后台、或系统判定该帧无需绘制）。一旦 rAF 被吞掉，
 *   调度标记永远清不掉 —— 后面所有 invalidate() 都会被
 *   「已有一个待执行任务」挡住，界面从此再也不刷新。
 *   表现就是：切了开关、点了按钮，数字纹丝不动。
 *
 * 做法：rAF 与 setTimeout 双双排队，谁先到谁执行，另一个作废。
 * 定时器兜底保证即使 rAF 被系统吞掉，界面也会在 ~16ms 内更新。
 * 从 48ms 降到 16ms：正常情况 rAF 一帧内刷新，WebView 暂停 rAF 时
 * 兜底也只多等一帧，显著改善「点完按钮才慢半拍」的体感。 */
let _scheduled = false;
let _rafId = 0;
let _timerId = 0;

function _doFlush() {
    _scheduled = false;
    if (_rafId) { try { cancelAnimationFrame(_rafId); } catch (e) {} _rafId = 0; }
    if (_timerId) { clearTimeout(_timerId); _timerId = 0; }
    flushRender();
}

function _schedule() {
    if (_scheduled) return;
    _scheduled = true;
    if (typeof requestAnimationFrame === 'function') {
        try { _rafId = requestAnimationFrame(_doFlush); } catch (e) { _rafId = 0; }
    }
    _timerId = setTimeout(_doFlush, 16);
}

function registerRender(name, fn) {
    if (typeof fn === 'function') renderFns[name] = fn;
}

function invalidate() {
    for (let i = 0; i < arguments.length; i++) dirtyMap[arguments[i]] = true;
    _schedule();
}

/* 加班数据变更后的统一刷新集合（v4.0.2 修复）。
 * 加班会影响：日历格加班角标(calendar)、选中日加班卡片(selected)、
 * 加班列表(otList)、加班汇总(otSummary)、加班管控提醒(otReminder)、
 * 工资页加班费(salary)、统计页(tabStats)。
 * 以前各入口各写一份、且普遍漏掉 calendar / selected，
 * 导致「今天记加班」后不实时显示，点另一天再回来才出现 ——
 * 因为 selectDate() 会刷全套，把漏掉的渲染器补上了。
 * 统一走这里，杜绝今后新增入口再漏刷。 */
function invalidateOvertime() {
    invalidate('otList', 'otSummary', 'salary', 'otReminder',
        'selected', 'calendar', 'tabStats');
}

function flushRender() {
    Object.keys(renderFns).forEach((name) => {
        if (!dirtyMap[name]) return;
        delete dirtyMap[name];
        try { renderFns[name](); } catch (e) { console.error('[render:' + name + ']', e); }
    });
}

/* 挂载到全局 App 对象 */
window.App = window.App || {};
App.CONST = CONST;
App.util = util;
App.registerRender = registerRender;
App.invalidate = invalidate;
App.invalidateOvertime = invalidateOvertime;
App.flushRender = flushRender;
App._renderFns = renderFns;
App._dirtyMap = dirtyMap;

})();
