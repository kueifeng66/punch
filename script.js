/**
 * Clock-In / Clock-Out Monthly Calendar Application
 * Matches the monthly calendar design of `website/`, highlights today with a
 * rotating rainbow border, prompts Punch In / Punch Out on entry, fills upper/lower
 * day-cell halves based on noon (12:00 PM), displays YYYY-MM-DD HH:MM:SS records
 * on double-click 3D card flip, and persists records to Firebase Realtime Database.
 */

// ============================================================================
// 1. CONSTANTS & APPLICATION STATE
// ============================================================================

const CONFIG = {
  MIN_YEAR: 1950,
  MAX_YEAR: 2050,
  DAY_CHECK_INTERVAL_MS: 60_000,
};

const WEEKDAYS_ZH = ['一', '二', '三', '四', '五', '六', '日'];
const WEEKDAY_LABELS = {
  0: '(日)',
  1: '(一)',
  2: '(二)',
  3: '(三)',
  4: '(四)',
  5: '(五)',
  6: '(六)',
};

/**
 * Returns the current local Date (supports optional ?mockTime=HH:MM:SS for time-slot verification).
 */
function getNow() {
  const cur = new Date();
  const mockTime = new URLSearchParams(window.location.search).get('mockTime');
  if (mockTime && /^\d{1,2}:\d{2}(:\d{2})?$/.test(mockTime.trim())) {
    const [hh, mm, ss = '0'] = mockTime.trim().split(':').map(Number);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 && ss >= 0 && ss <= 59) {
      return new Date(cur.getFullYear(), cur.getMonth(), cur.getDate(), hh, mm, ss);
    }
  }
  return cur;
}

const nowInit = getNow();

const state = {
  year: nowInit.getFullYear(),
  month: nowInit.getMonth() + 1,
  day: nowInit.getDate(),
  initialDay: nowInit.getDate(),
  punchData: {}, // Keyed by YYYY-MM-DD (persisted in Firebase Realtime Database)
  selectedDayInfo: null,
  flippedDayInfo: null,
  firebaseConnected: false,
  pendingWrites: [],
  lastTrailTime: 0,
  toastTimer: null,
};

const dom = {
  calendar: document.getElementById('calendar'),
  tooltip: document.getElementById('tooltip'),
  header: document.getElementById('header'),
  toast: document.getElementById('toast'),
  cardOverlay: document.getElementById('cardOverlay'),
  flipStage: document.getElementById('flipStage'),
  flipStageInner: document.getElementById('flipStageInner'),
  flipFrontFace: document.getElementById('flipFrontFace'),
  flipBackTitle: document.getElementById('flipBackTitle'),
  flipBackCloseBtn: document.getElementById('flipBackCloseBtn'),
  flipRecordsBody: document.getElementById('flipRecordsBody'),
  punchDialog: document.getElementById('punchDialog'),
  dialogLiveTime: document.getElementById('dialogLiveTime'),
  dialogPeriodHint: document.getElementById('dialogPeriodHint'),
  quickPunchInBtn: document.getElementById('quickPunchInBtn'),
  quickPunchOutBtn: document.getElementById('quickPunchOutBtn'),
};

// ============================================================================
// 2. DATE / TIME FORMATTING HELPERS
// ============================================================================

function pad2(num) {
  return String(num).padStart(2, '0');
}

/**
 * Formats a Date object into exact YYYY-MM-DD HH:MM:SS format.
 */
function formatDateTime(dateObj) {
  const yyyy = dateObj.getFullYear();
  const mm = pad2(dateObj.getMonth() + 1);
  const dd = pad2(dateObj.getDate());
  const hh = pad2(dateObj.getHours());
  const min = pad2(dateObj.getMinutes());
  const ss = pad2(dateObj.getSeconds());
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
}

/**
 * Formats year, month, day into zero-padded YYYY-MM-DD key.
 */
function formatDateKey(y, m, d) {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/** Returns 0 for Sunday, 1..6 for Monday..Saturday */
function zellerCongruence(d, m, y) {
  let month = m;
  let year = y;
  if (month < 3) {
    month += 12;
    year -= 1;
  }
  const k = year % 100;
  const j = Math.floor(year / 100);
  const h =
    (d + Math.floor((13 * (month + 1)) / 5) + k + Math.floor(k / 4) + Math.floor(j / 4) + 5 * j) % 7;
  return (h + 6) % 7;
}

const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

// ============================================================================
// 3. LUNAR CALENDAR & SOLAR TERMS ENGINE (Matching `website/script.js`)
// ============================================================================

const SOLAR_TERMS = [
  { name: '小寒', angle: 285 }, { name: '大寒', angle: 300 },
  { name: '立春', angle: 315 }, { name: '雨水', angle: 330 },
  { name: '驚蟄', angle: 345 }, { name: '春分', angle: 0 },
  { name: '清明', angle: 15 },  { name: '穀雨', angle: 30 },
  { name: '立夏', angle: 45 },  { name: '小滿', angle: 60 },
  { name: '芒種', angle: 75 },  { name: '夏至', angle: 90 },
  { name: '小暑', angle: 105 }, { name: '大暑', angle: 120 },
  { name: '立秋', angle: 135 }, { name: '處暑', angle: 150 },
  { name: '白露', angle: 165 }, { name: '秋分', angle: 180 },
  { name: '寒露', angle: 195 }, { name: '霜降', angle: 210 },
  { name: '立冬', angle: 225 }, { name: '小雪', angle: 240 },
  { name: '大雪', angle: 255 }, { name: '冬至', angle: 270 },
];

const LUNAR_DAY_NAMES = [
  '', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
];

const LUNAR_MONTH_NAMES = [
  '', '正月', '二月', '三月', '四月', '五月', '六月',
  '七月', '八月', '九月', '十月', '十一月', '十二月',
];

const LUNAR_INFO = [
  0x04bd8, 0x04ae0, 0x0a570, 0x054d5, 0x0d260, 0x0d950, 0x16554, 0x056a0, 0x09ad0, 0x055d2,
  0x04ae0, 0x0a5b6, 0x0a4d0, 0x0d250, 0x1d255, 0x0b540, 0x0d6a0, 0x0ada2, 0x095b0, 0x14977,
  0x04970, 0x0a4b0, 0x0b4b5, 0x06a50, 0x06d40, 0x1ab54, 0x02b60, 0x09570, 0x052f2, 0x04970,
  0x06566, 0x0d4a0, 0x0ea50, 0x06e95, 0x05ad0, 0x02b60, 0x186e3, 0x092e0, 0x1c8d7, 0x0c950,
  0x0d4a0, 0x1d8a6, 0x0b550, 0x056a0, 0x1a5b4, 0x025d0, 0x092d0, 0x0d2b2, 0x0a950, 0x0b557,
  0x06ca0, 0x0b550, 0x15355, 0x04da0, 0x0a5b0, 0x14573, 0x052b0, 0x0a9a8, 0x0e950, 0x06aa0,
  0x0aea6, 0x0ab50, 0x04b60, 0x0aae4, 0x0a570, 0x05260, 0x0f263, 0x0d950, 0x05b57, 0x056a0,
  0x096d0, 0x04dd5, 0x04ad0, 0x0a4d0, 0x0d4d4, 0x0d250, 0x0d558, 0x0b540, 0x0b6a0, 0x195a6,
  0x095b0, 0x049b0, 0x0a974, 0x0a4b0, 0x0b27a, 0x06a50, 0x06d40, 0x0af46, 0x0ab60, 0x09570,
  0x04af5, 0x04970, 0x064b0, 0x074a3, 0x0ea50, 0x06b58, 0x05ac0, 0x0ab60, 0x096d5, 0x092e0,
  0x0c960, 0x0d954, 0x0d4a0, 0x0da50, 0x07552, 0x056a0, 0x0abb7, 0x025d0, 0x092d0, 0x0cab5,
  0x0a950, 0x0b4a0, 0x0baa4, 0x0ad50, 0x055d9, 0x04ba0, 0x0a5b0, 0x15176, 0x052b0, 0x0a930,
  0x07954, 0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4e0, 0x0d260, 0x0ea65, 0x0d530,
  0x05aa0, 0x076a3, 0x096d0, 0x04afb, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250, 0x0d520, 0x0dd45,
  0x0b5a0, 0x056d0, 0x055b2, 0x049b0, 0x0a577, 0x0a4b0, 0x0aa50, 0x1b255, 0x06d20, 0x0ada0,
  0x14b63, 0x09370, 0x049f8, 0x04970, 0x064b0, 0x168a6, 0x0ea50, 0x06b20, 0x1a6c4, 0x0aae0,
  0x092e0, 0x0d2e3, 0x0c960, 0x0d557, 0x0d4a0, 0x0da50, 0x05d55, 0x056a0, 0x0a6d0, 0x055d4,
  0x052d0, 0x0a9b8, 0x0a950, 0x0b4a0, 0x0b6a6, 0x0ad50, 0x055a0, 0x0aba4, 0x0a5b0, 0x052b0,
  0x0b273, 0x06930, 0x07337, 0x06aa0, 0x0ad50, 0x14b55, 0x04b60, 0x0a570, 0x054e4, 0x0d160,
  0x0e968, 0x0d520, 0x0daa0, 0x16aa6, 0x056d0, 0x04ae0, 0x0a9d4, 0x0a4d0, 0x0d150, 0x0f252,
  0x0d520,
];

function dateToJD(date) {
  return date.getTime() / 86400000.0 + 2440587.5;
}

function getSunLongitude(jd) {
  const T = (jd - 2451545.0) / 36525.0;
  const L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  const M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T;
  const Mrad = (M * Math.PI) / 180.0;
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(Mrad) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * Mrad) +
    0.000289 * Math.sin(3 * Mrad);
  const omega = 125.04 - 1934.136 * T;
  const lambda = (L0 + C - 0.00569 - 0.00478 * Math.sin((omega * Math.PI) / 180.0)) % 360;
  return lambda < 0 ? lambda + 360 : lambda;
}

function getYearSolarTerms(targetYear) {
  const result = {};
  for (let m = 0; m < 12; m++) {
    const daysInMonth = new Date(targetYear, m + 1, 0).getDate();
    for (let d = 1; d <= daysInMonth; d++) {
      const l1 = getSunLongitude(dateToJD(new Date(Date.UTC(targetYear, m, d, -8))));
      const l2 = getSunLongitude(dateToJD(new Date(Date.UTC(targetYear, m, d, 16))));
      for (const term of SOLAR_TERMS) {
        const crossed = term.angle === 0 ? l1 > 350 && l2 < 10 : l1 <= term.angle && l2 > term.angle;
        if (crossed) result[`${targetYear}-${m + 1}-${d}`] = term.name;
      }
    }
  }
  return result;
}

const leapMonth = (y) => LUNAR_INFO[y - 1900] & 0xf;
const leapDays = (y) => (leapMonth(y) ? ((LUNAR_INFO[y - 1900] & 0x10000) ? 30 : 29) : 0);
const monthDays = (y, m) =>
  m >= 1 && m <= 12 ? ((LUNAR_INFO[y - 1900] & (0x10000 >> m)) ? 30 : 29) : -1;

function lYearDays(y) {
  let sum = 348;
  const info = LUNAR_INFO[y - 1900];
  for (let i = 0x8000; i > 0x8; i >>= 1) {
    if (info & i) sum += 1;
  }
  return sum + leapDays(y);
}

function solar2lunar(y, m, d) {
  if (y < 1900 || y > 2100) return null;
  let offset = (Date.UTC(y, m - 1, d) - Date.UTC(1900, 0, 31)) / 86400000;
  let temp = 0;
  let i;

  for (i = 1900; i < 2101 && offset > 0; i++) {
    temp = lYearDays(i);
    offset -= temp;
  }
  if (offset < 0) {
    offset += temp;
    i--;
  }

  const lYear = i;
  const leap = leapMonth(lYear);
  let isLeap = false;

  for (i = 1; i < 13 && offset > 0; i++) {
    if (leap > 0 && i === leap + 1 && !isLeap) {
      --i;
      isLeap = true;
      temp = leapDays(lYear);
    } else {
      temp = monthDays(lYear, i);
    }
    if (isLeap && i === leap + 1) isLeap = false;
    offset -= temp;
  }

  if (offset === 0 && leap > 0 && i === leap + 1) {
    if (isLeap) isLeap = false;
    else {
      isLeap = true;
      --i;
    }
  }
  if (offset < 0) {
    offset += temp;
    --i;
  }

  const lMonth = i;
  const lDay = Math.floor(offset + 1);
  const mDays = isLeap ? leapDays(lYear) : monthDays(lYear, lMonth);
  return { lYear, lMonth, lDay, isLeap, isBig: mDays === 30 };
}

function generateHolidayData(targetYear) {
  const y = parseInt(targetYear, 10);
  if (isNaN(y)) return {};

  const solarTerms = getYearSolarTerms(y);
  const daysMeta = [];
  const result = {};

  const isLunarNewYearDay = (dateObj) => {
    const l = solar2lunar(dateObj.getFullYear(), dateObj.getMonth() + 1, dateObj.getDate());
    return Boolean(l && l.lMonth === 1 && l.lDay === 1 && !l.isLeap);
  };

  for (let m = 1; m <= 12; m++) {
    const daysInMonth = new Date(y, m, 0).getDate();
    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(y, m - 1, d);
      const rawKey = `${y}-${m}-${d}`;
      const lunar = solar2lunar(y, m, d);
      const dayOfWeek = dt.getDay();

      const isSpringEve = isLunarNewYearDay(new Date(y, m - 1, d + 1));
      const isLittleSpringEve = isLunarNewYearDay(new Date(y, m - 1, d + 2));
      const isDragonBoat = lunar && lunar.lMonth === 5 && lunar.lDay === 5 && !lunar.isLeap;
      const isMidAutumn = lunar && lunar.lMonth === 8 && lunar.lDay === 15 && !lunar.isLeap;
      const isSpringBreak = lunar && lunar.lMonth === 1 && !lunar.isLeap && [1, 2, 3, 4].includes(lunar.lDay);

      let name = '';
      if (m === 4 && d === 4) name = '兒童節';
      else if (solarTerms[rawKey]) name = solarTerms[rawKey];
      else if (isDragonBoat) name = '端午節';
      else if (isMidAutumn) name = '中秋節';
      else if (isLittleSpringEve) name = '小年夜';
      else if (isSpringEve) name = '除夕';
      else if (isSpringBreak) name = LUNAR_DAY_NAMES[lunar.lDay];
      else if (lunar && lunar.lDay === 1) {
        const prefix = (lunar.isLeap ? '閏' : '') + (LUNAR_MONTH_NAMES[lunar.lMonth] || `${lunar.lMonth}月`);
        name = `${prefix}${lunar.isBig ? '大' : '小'}`;
      } else if (lunar) {
        name = LUNAR_DAY_NAMES[lunar.lDay] || `初${lunar.lDay}`;
      }

      const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
      const isFixedHoliday =
        (m === 1 && d === 1) ||
        (m === 2 && d === 28) ||
        (m === 4 && d === 4) ||
        solarTerms[rawKey] === '清明' ||
        (m === 5 && d === 1) ||
        isDragonBoat ||
        isMidAutumn ||
        (m === 9 && d === 28) ||
        (m === 10 && d === 10) ||
        (m === 10 && d === 25) ||
        (m === 12 && d === 25) ||
        isLittleSpringEve ||
        isSpringEve ||
        isSpringBreak;

      daysMeta.push({
        rawKey,
        dayOfWeek,
        name,
        isWeekend,
        isFixedHoliday,
        isHoliday: isWeekend || isFixedHoliday,
      });
    }
  }

  daysMeta.forEach((dm, idx) => {
    if (!dm.isFixedHoliday || !dm.isWeekend) return;
    if (dm.dayOfWeek === 6 && idx > 0 && !daysMeta[idx - 1].isHoliday) {
      daysMeta[idx - 1].isHoliday = true;
    } else if (dm.dayOfWeek === 0) {
      let nextIdx = idx + 1;
      while (nextIdx < daysMeta.length && daysMeta[nextIdx].isHoliday) nextIdx++;
      if (nextIdx < daysMeta.length) daysMeta[nextIdx].isHoliday = true;
    }
  });

  if (new Date(y + 1, 0, 1).getDay() === 6 && daysMeta.length > 0) {
    daysMeta[daysMeta.length - 1].isHoliday = true;
  }

  daysMeta.forEach((dm) => {
    result[dm.rawKey] = {
      lunarName: dm.name,
      isHoliday: dm.isHoliday,
    };
  });

  return result;
}

const holidayCache = {};
function getHolidayMeta(y, m, d) {
  if (!holidayCache[y]) {
    holidayCache[y] = generateHolidayData(y);
  }
  return holidayCache[y][`${y}-${m}-${d}`] || { lunarName: '', isHoliday: false };
}

// ============================================================================
// 4. 3D CYLINDER WHEEL PICKER ENGINE (Year & Month)
// ============================================================================

class CylinderWheelColumn {
  constructor({ container, wheelEl, items, itemClass, itemHeightRem, radiusRem, angleStep, maxVisibleDelta, onChange }) {
    this.container = container;
    this.wheelEl = wheelEl;
    this.items = items;
    this.itemClass = itemClass;
    this.itemHeightRem = itemHeightRem;
    this.radiusRem = radiusRem;
    this.angleStep = angleStep;
    this.maxVisibleDelta = maxVisibleDelta;
    this.onChange = onChange;

    this.currentIndex = 0;
    this.floatIndex = 0;
    this.isDragging = false;
    this.startY = 0;
    this.startFloatIndex = 0;
    this.lastY = 0;
    this.lastTime = 0;
    this.velocity = 0;
    this.dragDistance = 0;
    this.animId = null;
    this.targetIndex = null;
    this.wheelAccum = 0;
    this.wheelTimer = null;

    this.render();
    this.bindEvents();
  }

  getRemPx() {
    return parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
  }

  render() {
    this.wheelEl.innerHTML = '';
    this.domItems = this.items.map((item, idx) => {
      const div = document.createElement('div');
      div.className = this.itemClass;
      div.textContent = item.label;
      div.dataset.index = String(idx);
      div.dataset.value = String(item.value);
      this.wheelEl.appendChild(div);
      return div;
    });
  }

  updateVisuals(fIndex) {
    const nearestInt = Math.round(fIndex);
    this.floatIndex = fIndex;

    if (nearestInt !== this.currentIndex && nearestInt >= 0 && nearestInt < this.items.length) {
      this.currentIndex = nearestInt;
    }

    const remPx = this.getRemPx();
    const cylinderRadius = this.radiusRem * remPx;
    const rad = Math.PI / 180;

    for (let i = 0; i < this.domItems.length; i++) {
      const delta = i - fIndex;
      const el = this.domItems[i];

      if (Math.abs(delta) > this.maxVisibleDelta) {
        el.style.display = 'none';
        el.classList.remove('active');
        continue;
      }

      el.style.display = 'flex';
      const thetaDeg = delta * this.angleStep;
      const thetaRad = thetaDeg * rad;
      const y = cylinderRadius * Math.sin(thetaRad);
      const z = cylinderRadius * (Math.cos(thetaRad) - 1);
      const opacity = Math.max(0.14, Math.pow(Math.cos(thetaRad), 2.4));
      const scale = 1 - (1 - Math.cos(thetaRad)) * 0.45;

      el.style.transform = `translate3d(0, ${y.toFixed(2)}px, ${z.toFixed(2)}px) rotateX(${(-thetaDeg).toFixed(2)}deg) scale(${scale.toFixed(3)})`;
      el.style.opacity = opacity.toFixed(3);
      el.classList.toggle('active', Math.abs(delta) < 0.35);
    }

    const active = this.items[this.currentIndex];
    if (active) {
      this.container.setAttribute('aria-valuenow', String(active.value));
      this.container.setAttribute('aria-valuetext', active.label);
    }
  }

  snapTo(targetIdx, duration = 220, forceNotify = false) {
    if (this.animId) cancelAnimationFrame(this.animId);
    const clampedIdx = clamp(targetIdx, 0, this.items.length - 1);
    this.targetIndex = clampedIdx;
    const startF = this.floatIndex;
    const change = clampedIdx - startF;

    if (Math.abs(change) < 0.001) {
      this.animId = null;
      this.targetIndex = null;
      this.updateVisuals(clampedIdx);
      this.floatIndex = clampedIdx;
      this.currentIndex = clampedIdx;
      this.onChange?.(this.items[clampedIdx], forceNotify);
      return;
    }

    const startTime = performance.now();
    const step = (ts) => {
      const t = Math.min(1, (ts - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      this.updateVisuals(startF + change * eased);

      if (t < 1) {
        this.animId = requestAnimationFrame(step);
      } else {
        this.animId = null;
        this.targetIndex = null;
        this.updateVisuals(clampedIdx);
        this.floatIndex = clampedIdx;
        this.currentIndex = clampedIdx;
        this.onChange?.(this.items[clampedIdx], forceNotify);
      }
    };

    this.animId = requestAnimationFrame(step);
  }

  setImmediate(idx, notify = false) {
    if (this.animId) cancelAnimationFrame(this.animId);
    this.animId = null;
    this.targetIndex = null;
    const clampedIdx = clamp(idx, 0, this.items.length - 1);
    this.updateVisuals(clampedIdx);
    this.floatIndex = clampedIdx;
    this.currentIndex = clampedIdx;
    if (notify) this.onChange?.(this.items[clampedIdx], true);
  }

  bindEvents() {
    const getClientY = (e) => e.clientY ?? e.touches?.[0]?.clientY ?? 0;

    const onPointerMove = (e) => {
      if (!this.isDragging) return;
      const clientY = getClientY(e);
      this.dragDistance += Math.abs(clientY - this.lastY);
      const itemHeightPx = this.itemHeightRem * this.getRemPx();

      let candidate = this.startFloatIndex + -(clientY - this.startY) / itemHeightPx;
      const max = this.items.length - 1;
      if (candidate < 0) candidate *= 0.25;
      else if (candidate > max) candidate = max + (candidate - max) * 0.25;

      const ts = performance.now();
      const dt = ts - this.lastTime;
      if (dt > 10) {
        this.velocity = (-(clientY - this.lastY) / itemHeightPx) / (dt / 16.67);
        this.lastY = clientY;
        this.lastTime = ts;
      }
      this.updateVisuals(candidate);
    };

    const onPointerUp = (e) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);

      const max = this.items.length - 1;
      if (this.dragDistance < 5) {
        const itemEl = e.target.closest('[data-index]');
        if (itemEl) {
          this.snapTo(parseInt(itemEl.dataset.index, 10), 220, true);
          return;
        }
      }

      if (this.floatIndex < 0) return this.snapTo(0, 200);
      if (this.floatIndex > max) return this.snapTo(max, 200);

      if (Math.abs(this.velocity) > 0.08) {
        let currentF = this.floatIndex;
        let v = this.velocity;
        const momentumStep = () => {
          v *= 0.92;
          currentF += v;
          if (currentF < -0.5 || currentF > max + 0.5 || Math.abs(v) < 0.02) {
            this.snapTo(Math.round(clamp(currentF, 0, max)), 200);
          } else {
            this.updateVisuals(currentF);
            this.animId = requestAnimationFrame(momentumStep);
          }
        };
        this.animId = requestAnimationFrame(momentumStep);
      } else {
        this.snapTo(Math.round(clamp(this.floatIndex, 0, max)), 180);
      }
    };

    this.container.addEventListener('pointerdown', (e) => {
      if (this.animId) cancelAnimationFrame(this.animId);
      this.animId = null;
      this.targetIndex = null;
      this.wheelAccum = 0;
      this.isDragging = true;
      const clientY = getClientY(e);
      this.startY = this.lastY = clientY;
      this.startFloatIndex = this.floatIndex;
      this.lastTime = performance.now();
      this.velocity = 0;
      this.dragDistance = 0;

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
      if (e.pointerId && this.container.setPointerCapture) {
        try { this.container.setPointerCapture(e.pointerId); } catch (_) {}
      }
    });

    this.container.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!e.deltaY) return;

      let step = 0;
      if (e.deltaMode !== 0 || Math.abs(e.deltaY) >= 30) {
        step = Math.sign(e.deltaY);
        this.wheelAccum = 0;
      } else {
        if (this.wheelAccum !== 0 && Math.sign(e.deltaY) !== Math.sign(this.wheelAccum)) {
          this.wheelAccum = 0;
        }
        this.wheelAccum += e.deltaY;
        if (Math.abs(this.wheelAccum) >= 30) {
          step = Math.sign(this.wheelAccum);
          this.wheelAccum = 0;
        }
      }

      clearTimeout(this.wheelTimer);
      this.wheelTimer = setTimeout(() => { this.wheelAccum = 0; }, 150);

      if (step !== 0) {
        const baseIndex = this.targetIndex ?? Math.round(this.floatIndex);
        this.snapTo(baseIndex + step, 160);
      }
    }, { passive: false });

    this.container.addEventListener('keydown', (e) => {
      const stepMap = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5 };
      if (e.key in stepMap) {
        e.preventDefault();
        const baseIndex = this.targetIndex ?? this.currentIndex;
        this.snapTo(baseIndex + stepMap[e.key], 180);
      }
    });
  }
}

class IosWheelPicker {
  constructor({ yearColumn, monthColumn, minYear, maxYear, initialYear, initialMonth, onSelect }) {
    this.onSelect = onSelect || (() => {});
    this.lastYear = initialYear || minYear;
    this.lastMonth = initialMonth || 1;

    this.yearList = Array.from({ length: maxYear - minYear + 1 }, (_, i) => ({
      value: minYear + i,
      label: `${minYear + i}年`,
    }));
    this.monthList = Array.from({ length: 12 }, (_, i) => ({
      value: i + 1,
      label: `${i + 1}月`,
    }));

    const notify = () => {
      const y = this.yearList[this.yearCol.currentIndex].value;
      const m = this.monthList[this.monthCol.currentIndex].value;
      if (y !== this.lastYear || m !== this.lastMonth) {
        this.lastYear = y;
        this.lastMonth = m;
        this.onSelect(y, m);
      }
    };

    this.yearCol = new CylinderWheelColumn({
      container: yearColumn,
      wheelEl: yearColumn.querySelector('.ios-picker-wheel'),
      items: this.yearList,
      itemClass: 'ios-picker-item',
      itemHeightRem: 2.6,
      radiusRem: 4.8,
      angleStep: 26,
      maxVisibleDelta: 2.3,
      onChange: notify,
    });

    this.monthCol = new CylinderWheelColumn({
      container: monthColumn,
      wheelEl: monthColumn.querySelector('.ios-picker-wheel'),
      items: this.monthList,
      itemClass: 'ios-picker-item',
      itemHeightRem: 2.6,
      radiusRem: 4.8,
      angleStep: 26,
      maxVisibleDelta: 2.3,
      onChange: notify,
    });

    this.setValue(this.lastYear, this.lastMonth, false);
  }

  setValue(targetYear, targetMonth, animate = true) {
    this.lastYear = targetYear;
    this.lastMonth = targetMonth;
    const yIdx = this.yearList.findIndex((i) => i.value === targetYear);
    const mIdx = this.monthList.findIndex((i) => i.value === targetMonth);

    if (yIdx !== -1) {
      animate && Math.abs(this.yearCol.currentIndex - yIdx) <= 5
        ? this.yearCol.snapTo(yIdx, 240)
        : this.yearCol.setImmediate(yIdx, false);
    }
    if (mIdx !== -1) {
      animate && Math.abs(this.monthCol.currentIndex - mIdx) <= 5
        ? this.monthCol.snapTo(mIdx, 240)
        : this.monthCol.setImmediate(mIdx, false);
    }
  }
}

// ============================================================================
// 5. PUNCH DATA NORMALIZATION & FIREBASE REALTIME DATABASE SYNC
// ============================================================================

/**
 * Normalizes a single day's Firebase or local record into:
 * {
 *   date,
 *   upperStatus: 'in'|'out'|null,
 *   upperTimestamp: string|null,
 *   lowerStatus: 'in'|'out'|null,
 *   lowerTimestamp: string|null,
 *   records: [...]
 * }
 */
function normalizeDayEntry(dateKey, raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      date: dateKey,
      upperStatus: null,
      upperTimestamp: null,
      lowerStatus: null,
      lowerTimestamp: null,
      records: [],
    };
  }

  let recordsList = [];
  if (raw.records && typeof raw.records === 'object') {
    recordsList = Object.entries(raw.records)
      .map(([id, item]) => ({ id, ...item }))
      .filter((r) => r && r.timestamp)
      .sort((a, b) => {
        if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt) {
          return a.createdAt - b.createdAt;
        }
        return String(a.timestamp).localeCompare(String(b.timestamp));
      });
  }

  let upperStatus = raw.upperStatus || null;
  let upperTimestamp = raw.upperTimestamp || null;
  let lowerStatus = raw.lowerStatus || null;
  let lowerTimestamp = raw.lowerTimestamp || null;

  // Derive authoritative latest upper/lower half status and timestamp from chronological records
  recordsList.forEach((rec) => {
    const act = rec.action === 'out' || rec.type === 'Punch Out' ? 'out' : 'in';
    let isAM = rec.period === 'AM';
    if (!rec.period && typeof rec.timestamp === 'string') {
      const timePart = rec.timestamp.split(' ')[1] || '';
      const hour = parseInt(timePart.split(':')[0], 10);
      if (!isNaN(hour)) isAM = hour < 12;
    }
    if (isAM) {
      upperStatus = act;
      upperTimestamp = rec.timestamp;
    } else {
      lowerStatus = act;
      lowerTimestamp = rec.timestamp;
    }
  });

  return {
    date: dateKey,
    upperStatus,
    upperTimestamp,
    lowerStatus,
    lowerTimestamp,
    records: recordsList,
  };
}

async function writePunchToFirebase(dateKey, entry, isBeforeNoon, action) {
  const db = window.firebaseDB;
  const ref = window.firebaseRef;
  const update = window.firebaseUpdate;
  const push = window.firebasePush;
  const set = window.firebaseSet;

  if (!db || !ref || !update || !push || !set) {
    state.pendingWrites.push({ dateKey, entry, isBeforeNoon, action });
    return;
  }

  try {
    const recordsRef = ref(db, `punches/${dateKey}/records`);
    const newRecordRef = push(recordsRef);
    await set(newRecordRef, entry);

    const dayPatch = {
      date: dateKey,
      updatedAt: entry.timestamp,
    };
    if (isBeforeNoon) {
      dayPatch.upperStatus = action;
      dayPatch.upperTimestamp = entry.timestamp;
    } else {
      dayPatch.lowerStatus = action;
      dayPatch.lowerTimestamp = entry.timestamp;
    }
    await update(ref(db, `punches/${dateKey}`), dayPatch);
  } catch (err) {
    console.error('Error saving punch record to Firebase:', err);
    showToast(`Saved locally (Firebase sync error: ${err.message})`);
  }
}

function initFirebaseRealtimeSync() {
  if (state.firebaseConnected) return;
  const db = window.firebaseDB;
  const ref = window.firebaseRef;
  const onValue = window.firebaseOnValue;
  if (!db || !ref || !onValue) return;

  state.firebaseConnected = true;

  // Flush any punches queued before the Firebase module finished loading
  while (state.pendingWrites.length > 0) {
    const job = state.pendingWrites.shift();
    writePunchToFirebase(job.dateKey, job.entry, job.isBeforeNoon, job.action);
  }

  onValue(
    ref(db, 'punches'),
    (snapshot) => {
      const val = snapshot.exists() ? snapshot.val() : {};
      const nextData = {};
      if (val && typeof val === 'object') {
        Object.keys(val).forEach((dateKey) => {
          nextData[dateKey] = normalizeDayEntry(dateKey, val[dateKey]);
        });
      }
      state.punchData = nextData;
      applyPunchDataToCalendar();
    },
    (err) => {
      console.error('Firebase Realtime Database read error:', err);
    }
  );
}

/**
 * Records a Punch In ('in') or Punch Out ('out') at the given Date (defaults to getNow()).
 */
function recordPunch(action, customDate = getNow()) {
  const normalizedAction = action === 'out' ? 'out' : 'in';
  const timestamp = formatDateTime(customDate);
  const y = customDate.getFullYear();
  const m = customDate.getMonth() + 1;
  const d = customDate.getDate();
  const dateKey = formatDateKey(y, m, d);
  const isBeforeNoon = customDate.getHours() < 12;
  const period = isBeforeNoon ? 'AM' : 'PM';
  const typeLabel = normalizedAction === 'in' ? 'Punch In' : 'Punch Out';

  const entry = {
    action: normalizedAction,
    type: typeLabel,
    period,
    timestamp,
    createdAt: customDate.getTime(),
  };

  // Optimistic local state update for instant visual feedback
  const existing = state.punchData[dateKey] || {
    date: dateKey,
    upperStatus: null,
    upperTimestamp: null,
    lowerStatus: null,
    lowerTimestamp: null,
    records: [],
  };
  const updatedRecords = [...existing.records, { id: `local-${entry.createdAt}`, ...entry }];
  state.punchData[dateKey] = {
    date: dateKey,
    upperStatus: isBeforeNoon ? normalizedAction : existing.upperStatus,
    upperTimestamp: isBeforeNoon ? timestamp : existing.upperTimestamp,
    lowerStatus: isBeforeNoon ? existing.lowerStatus : normalizedAction,
    lowerTimestamp: isBeforeNoon ? existing.lowerTimestamp : timestamp,
    records: updatedRecords,
  };

  // Ensure the month containing the punched date is visible
  if (state.year !== y || state.month !== m) {
    selectYearMonth(y, m);
  } else {
    applyPunchDataToCalendar();
  }

  // Show updated tooltip for the punched day on mobile / touch devices
  if (window.innerWidth <= 480 || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    selectDayForTooltip(dateKey, y, m, d);
  }

  // Persist to Firebase Realtime Database
  writePunchToFirebase(dateKey, entry, isBeforeNoon, normalizedAction);

  const halfLabel = isBeforeNoon ? 'Upper half' : 'Lower half';
  const colorLabel = normalizedAction === 'in' ? 'light green' : 'dark green';
  showToast(`✓ ${typeLabel}: ${timestamp} (${halfLabel} • ${colorLabel})`);
}

// ============================================================================
// 6. UI RENDERING: HEADER, CALENDAR GRID, HALF-CELL FILLS & 3D CARD FLIP
// ============================================================================

function showToast(message) {
  if (!dom.toast) return;
  dom.toast.textContent = message;
  dom.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, 4200);
}

function updateClocks() {
  const cur = getNow();
  const clockEl = document.querySelector('.header-cell-clock');
  if (clockEl) {
    clockEl.textContent = cur.toLocaleTimeString('en-GB', { hour12: false });
  }

  if (dom.punchDialog?.open) {
    if (dom.dialogLiveTime) {
      dom.dialogLiveTime.textContent = formatDateTime(cur);
    }
    const isAM = cur.getHours() < 12;
    dom.punchDialog.dataset.period = isAM ? 'AM' : 'PM';
    if (dom.dialogPeriodHint) {
      dom.dialogPeriodHint.textContent = isAM
        ? 'Before 12:00 PM (Noon) • Fills Upper Half'
        : 'After 12:00 PM (Noon) • Fills Lower Half';
    }
  }
}

function renderHeaderCellContent(y, m, d, showFullDate = true) {
  const headerCell = document.querySelector('.header-cell');
  if (!headerCell) return;

  if (showFullDate && d) {
    const weekText = WEEKDAY_LABELS[zellerCongruence(d, m, y)] || '(日)';
    headerCell.innerHTML = `
      <span class="header-cell-year">${y} 年</span>
      <span class="header-cell-date">${m}月 ${d}日</span>
      <span class="header-cell-weekday">${weekText}</span>
      <span class="header-cell-clock"></span>
    `;
  } else {
    headerCell.innerHTML = `
      <span class="header-cell-year">${y} 年</span>
      <span class="header-cell-date">${m} 月</span>
    `;
  }
  updateClocks();
}

function createHeaderCell(y, m, d) {
  if (!dom.header) return;
  let headerCell = document.querySelector('.header-cell');
  if (!headerCell) {
    headerCell = document.createElement('div');
    headerCell.className = 'header-cell';
    dom.header.appendChild(headerCell);
    dom.header.addEventListener('click', () => openPunchDialog());
  }
  renderHeaderCellContent(y, m, d, true);
}

function highlightWeekdayForDate(d, m, y) {
  const weekdays = document.querySelectorAll('#calendar .weekday');
  weekdays.forEach((el) => el.classList.remove('active-weekday'));
  if (!d || !m || !y) return;
  const dow = zellerCongruence(d, m, y);
  const colIndex = dow === 0 ? 6 : dow - 1;
  weekdays[colIndex]?.classList.add('active-weekday');
}

function clearWeekdayHighlight() {
  document.querySelectorAll('#calendar .weekday').forEach((el) => el.classList.remove('active-weekday'));
}

function positionTooltip() {
  if (!dom.tooltip) return;

  if (window.innerWidth <= 480) {
    const pickerEl = document.querySelector('.picker-container');
    const calEl = dom.calendar;
    if (!pickerEl || !calEl) return;

    const pickerRect = pickerEl.getBoundingClientRect();
    const calRect = calEl.getBoundingClientRect();

    dom.tooltip.style.width = `${pickerRect.width}px`;
    dom.tooltip.style.left = `${Math.max(6, pickerRect.left)}px`;

    const tipHeight = dom.tooltip.offsetHeight || 72;
    if (pickerRect.top >= tipHeight + 10) {
      dom.tooltip.style.top = `${Math.max(8, pickerRect.top - tipHeight - 8)}px`;
    } else if (window.innerHeight - calRect.bottom >= tipHeight + 10) {
      dom.tooltip.style.top = `${calRect.bottom + 8}px`;
    } else {
      dom.tooltip.style.top = '8px';
    }
    return;
  }

  if (!dom.header) return;
  dom.tooltip.style.width = '';
  const rect = dom.header.getBoundingClientRect();
  dom.tooltip.style.top = `${rect.bottom + 6}px`;
  dom.tooltip.style.left = `${Math.max(8, rect.left - 2)}px`;
}

function extractTimePart(timestamp) {
  if (!timestamp || typeof timestamp !== 'string') return '';
  const parts = timestamp.trim().split(/\s+/);
  return parts.length > 1 ? parts[1] : parts[0];
}

function formatTooltipSlot(prefix, status, timestamp) {
  if (!status) return `${prefix}: —`;
  const actionText = status === 'in' ? 'In' : 'Out';
  const timeStr = extractTimePart(timestamp);
  return timeStr ? `${prefix}: ${actionText} ${timeStr}` : `${prefix}: ${actionText}`;
}

function showDayTooltip(dateKey, y, m, d) {
  if (!dom.tooltip || state.flippedDayInfo) return;
  const holidayMeta = getHolidayMeta(y, m, d);
  const dayData = state.punchData[dateKey];

  const upperText = formatTooltipSlot('▲ AM', dayData?.upperStatus, dayData?.upperTimestamp);
  const lowerText = formatTooltipSlot('▼ PM', dayData?.lowerStatus, dayData?.lowerTimestamp);
  const isTouchLayout =
    window.innerWidth <= 480 || !window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  dom.tooltip.innerHTML = '';

  const titleSpan = document.createElement('span');
  titleSpan.className = 'tooltip-day';
  titleSpan.textContent = `${dateKey}${holidayMeta.lunarName ? ` (${holidayMeta.lunarName})` : ''}`;

  const statusSpan = document.createElement('span');
  statusSpan.className = 'tooltip-status';
  if (window.innerWidth <= 480) {
    const amSpan = document.createElement('span');
    amSpan.textContent = upperText;
    const pmSpan = document.createElement('span');
    pmSpan.textContent = lowerText;
    statusSpan.append(amSpan, pmSpan);
  } else {
    statusSpan.textContent = `${upperText}\n${lowerText}`;
  }

  const hintSpan = document.createElement('span');
  hintSpan.className = 'tooltip-hint';
  hintSpan.textContent = isTouchLayout ? 'Double-tap card to flip' : 'Double-click card to flip';

  dom.tooltip.append(titleSpan, statusSpan, hintSpan);
  dom.tooltip.style.display = 'block';
  positionTooltip();
}

function clearDaySelection() {
  state.selectedDayInfo = null;
  document.querySelectorAll('#calendar .card.active-card').forEach((el) => {
    el.classList.remove('active-card');
  });
  document.querySelectorAll('#calendar .card-face.day.selected-day').forEach((el) => {
    el.classList.remove('selected-day');
  });
  clearWeekdayHighlight();
  hideTooltip();
}

function selectDayForTooltip(dateKey, y, m, d) {
  state.selectedDayInfo = { dateKey, y, m, d };
  document.querySelectorAll('#calendar .card.active-card').forEach((el) => {
    el.classList.remove('active-card');
  });
  document.querySelectorAll('#calendar .card-face.day.selected-day').forEach((el) => {
    el.classList.remove('selected-day');
  });
  const targetCard = document.querySelector(`#calendar .card[data-date-key="${dateKey}"]`);
  if (targetCard) {
    targetCard.classList.add('active-card');
    targetCard.querySelector('.card-face.day')?.classList.add('selected-day');
  }
  highlightWeekdayForDate(d, m, y);
  showDayTooltip(dateKey, y, m, d);
}

function hideTooltip() {
  if (dom.tooltip) dom.tooltip.style.display = 'none';
}

/**
 * Updates a date card's front face upper/lower green half-cell fills and dot indicator.
 */
function renderCardPunchState(card) {
  const dateKey = card.dataset.dateKey;
  if (!dateKey) return;

  const frontFace = card.querySelector('.card-face.day');
  if (!frontFace) return;

  const dayData = state.punchData[dateKey];
  frontFace.classList.remove('upper-in', 'upper-out', 'lower-in', 'lower-out');

  if (dayData?.upperStatus === 'in') frontFace.classList.add('upper-in');
  else if (dayData?.upperStatus === 'out') frontFace.classList.add('upper-out');

  if (dayData?.lowerStatus === 'in') frontFace.classList.add('lower-in');
  else if (dayData?.lowerStatus === 'out') frontFace.classList.add('lower-out');

  const records = dayData?.records || [];
  const existingDot = frontFace.querySelector('.note-dot');
  if (records.length > 0) {
    if (!existingDot) {
      const dot = document.createElement('span');
      dot.className = 'note-dot';
      dot.setAttribute('aria-hidden', 'true');
      frontFace.appendChild(dot);
    }
  } else if (existingDot) {
    existingDot.remove();
  }
}

/**
 * Populates the centered 3D flip stage with the specified date's recorded YYYY-MM-DD HH:MM:SS logs.
 */
function populateFlipStageContent(dateKey, y, m, d) {
  if (!dom.flipFrontFace || !dom.flipBackTitle || !dom.flipRecordsBody) return;

  const dow = zellerCongruence(d, m, y);
  const weekLabel = WEEKDAY_LABELS[dow] || '';
  const dayData = state.punchData[dateKey];

  // Mirror day's colors & number on the front face for the 0 -> 90deg half of the 3D flip
  dom.flipFrontFace.className = 'flip-stage-face flip-stage-front';
  if (dayData?.upperStatus === 'in') dom.flipFrontFace.classList.add('upper-in');
  else if (dayData?.upperStatus === 'out') dom.flipFrontFace.classList.add('upper-out');
  if (dayData?.lowerStatus === 'in') dom.flipFrontFace.classList.add('lower-in');
  else if (dayData?.lowerStatus === 'out') dom.flipFrontFace.classList.add('lower-out');

  dom.flipFrontFace.innerHTML = '';
  const frontNum = document.createElement('span');
  frontNum.className = 'flip-front-day';
  frontNum.textContent = String(d);
  dom.flipFrontFace.appendChild(frontNum);

  dom.flipBackTitle.textContent = `${dateKey} ${weekLabel}`;
  dom.flipBackCloseBtn?.setAttribute('aria-label', `Close ${dateKey} card`);

  const records = dayData?.records || [];
  dom.flipRecordsBody.innerHTML = '';

  if (records.length === 0) {
    const emptyMsg = document.createElement('div');
    emptyMsg.className = 'no-records-msg';
    emptyMsg.textContent = 'No clock-in / clock-out records for this date.';
    dom.flipRecordsBody.appendChild(emptyMsg);
    return;
  }

  records.forEach((rec) => {
    const isOut = rec.action === 'out' || rec.type === 'Punch Out';
    const item = document.createElement('div');
    item.className = `punch-record-item ${isOut ? 'record-out' : 'record-in'}`;

    const topRow = document.createElement('div');
    topRow.className = 'record-top-row';

    const badge = document.createElement('span');
    badge.className = 'record-badge';
    badge.textContent = isOut ? 'Punch Out' : 'Punch In';

    const periodTag = document.createElement('span');
    periodTag.className = 'record-period-tag';
    const isAM = rec.period
      ? rec.period === 'AM'
      : parseInt((rec.timestamp.split(' ')[1] || '0').split(':')[0], 10) < 12;
    periodTag.textContent = isAM ? 'Before 12:00 PM' : 'After 12:00 PM';

    topRow.append(badge, periodTag);

    const tsEl = document.createElement('div');
    tsEl.className = 'record-timestamp';
    tsEl.textContent = rec.timestamp;

    item.append(topRow, tsEl);
    dom.flipRecordsBody.appendChild(item);
  });
}

function applyPunchDataToCalendar() {
  document.querySelectorAll('#calendar .card').forEach((card) => {
    renderCardPunchState(card);
  });

  // Live-refresh open tooltip or flipped card when Firebase RTDB syncs
  if (state.selectedDayInfo && dom.tooltip?.style.display === 'block') {
    const { dateKey, y, m, d } = state.selectedDayInfo;
    showDayTooltip(dateKey, y, m, d);
  }
  if (state.flippedDayInfo) {
    const { dateKey, y, m, d } = state.flippedDayInfo;
    populateFlipStageContent(dateKey, y, m, d);
  }
}

let lastFlipActionTime = 0;
let flipCloseTimer = null;

function closeAllFlippedCards() {
  if (!dom.flipStage || dom.flipStage.hidden) {
    dom.cardOverlay?.classList.remove('active');
    state.flippedDayInfo = null;
    return;
  }

  state.flippedDayInfo = null;
  dom.flipStage.classList.remove('is-flipped');
  dom.cardOverlay?.classList.remove('active');

  clearTimeout(flipCloseTimer);
  flipCloseTimer = setTimeout(() => {
    if (!state.flippedDayInfo && dom.flipStage) {
      dom.flipStage.hidden = true;
    }
  }, 320);
}

function openFlipCard(dateKey, y, m, d) {
  const nowTs = performance.now();
  if (nowTs - lastFlipActionTime < 360) return;
  lastFlipActionTime = nowTs;

  clearTimeout(flipCloseTimer);
  hideTooltip();

  state.flippedDayInfo = { dateKey, y, m, d };
  populateFlipStageContent(dateKey, y, m, d);

  if (dom.flipStage) {
    dom.flipStage.classList.remove('is-flipped');
    dom.flipStage.hidden = false;
    // Force reflow so WebKit plays the 0deg -> 180deg 3D flip smoothly every time
    void dom.flipStage.offsetWidth;
    dom.flipStage.classList.add('is-flipped');
  }
  dom.cardOverlay?.classList.add('active');
}

function initFlipStageControls() {
  if (dom.cardOverlay && !dom.cardOverlay.dataset.bound) {
    dom.cardOverlay.dataset.bound = 'true';
    const dismissOverlay = (e) => {
      if (performance.now() - lastFlipActionTime < 420) return;
      if (e.type === 'touchend' && e.cancelable) e.preventDefault();
      lastFlipActionTime = performance.now();
      closeAllFlippedCards();
    };
    dom.cardOverlay.addEventListener('click', dismissOverlay);
    dom.cardOverlay.addEventListener('touchend', dismissOverlay, { passive: false });
  }

  if (dom.flipBackCloseBtn && !dom.flipBackCloseBtn.dataset.bound) {
    dom.flipBackCloseBtn.dataset.bound = 'true';
    const handleClose = (e) => {
      if (e.type === 'touchend' && e.cancelable) e.preventDefault();
      e.stopPropagation();
      lastFlipActionTime = performance.now();
      closeAllFlippedCards();
    };
    dom.flipBackCloseBtn.addEventListener('click', handleClose);
    dom.flipBackCloseBtn.addEventListener('touchend', handleClose, { passive: false });
  }

  if (dom.flipStageInner && !dom.flipStageInner.dataset.bound) {
    dom.flipStageInner.dataset.bound = 'true';

    const tryCloseFromDouble = (e) => {
      if (performance.now() - lastFlipActionTime < 360) return;
      if (e?.cancelable) e.preventDefault();
      e?.stopPropagation();
      lastFlipActionTime = performance.now();
      closeAllFlippedCards();
    };

    dom.flipStageInner.addEventListener('dblclick', (e) => {
      if (e.target.closest('.back-close-btn')) return;
      tryCloseFromDouble(e);
    });

    // Touch double-tap anywhere on the flipped card (ignoring vertical scroll gestures)
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let moved = false;
    let lastTapTs = 0;
    let lastTapX = 0;
    let lastTapY = 0;

    dom.flipStageInner.addEventListener(
      'touchstart',
      (e) => {
        if (!e.touches || e.touches.length !== 1) {
          moved = true;
          lastTapTs = 0;
          return;
        }
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        startTime = performance.now();
        moved = false;
      },
      { passive: true }
    );

    dom.flipStageInner.addEventListener(
      'touchmove',
      (e) => {
        if (moved || !e.touches || e.touches.length !== 1) {
          moved = true;
          return;
        }
        if (Math.hypot(e.touches[0].clientX - startX, e.touches[0].clientY - startY) > 12) {
          moved = true;
        }
      },
      { passive: true }
    );

    dom.flipStageInner.addEventListener(
      'touchend',
      (e) => {
        if (e.target.closest('.back-close-btn') || moved || !e.changedTouches || e.changedTouches.length !== 1) return;
        const nowTs = performance.now();
        if (nowTs - startTime > 500) {
          lastTapTs = 0;
          return;
        }
        const ex = e.changedTouches[0].clientX;
        const ey = e.changedTouches[0].clientY;
        const dt = nowTs - lastTapTs;
        const dist = Math.hypot(ex - lastTapX, ey - lastTapY);
        if (dt >= 25 && dt <= 500 && dist <= 55) {
          lastTapTs = 0;
          tryCloseFromDouble(e);
        } else {
          lastTapTs = nowTs;
          lastTapX = ex;
          lastTapY = ey;
        }
      },
      { passive: false }
    );

    // Rapid two-click fallback (touch-action: manipulation clicks & automation)
    let lastStageClickTs = 0;
    dom.flipStageInner.addEventListener('click', (e) => {
      if (e.target.closest('.back-close-btn')) return;
      const nowTs = performance.now();
      const dt = nowTs - lastStageClickTs;
      if (dt >= 20 && dt <= 500) {
        lastStageClickTs = 0;
        tryCloseFromDouble(e);
      } else {
        lastStageClickTs = nowTs;
      }
    });
  }
}

function attachCardInteractions(card, dateKey, y, m, d) {
  // 1. Desktop mouse hover
  card.addEventListener('mouseenter', () => {
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    highlightWeekdayForDate(d, m, y);
    showDayTooltip(dateKey, y, m, d);
  });

  card.addEventListener('mouseleave', () => {
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    if (state.selectedDayInfo?.dateKey === dateKey) return;
    clearWeekdayHighlight();
    hideTooltip();
  });

  // 2. Desktop native double-click
  card.addEventListener('dblclick', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openFlipCard(dateKey, y, m, d);
  });

  // 3. iPhone / iOS Safari TouchEvent recognizer:
  //    - Single tap immediately shows the day's tooltip (In / Out HH:MM:SS)
  //    - Double tap (<= 500ms) flips the card in 3D to show full YYYY-MM-DD HH:MM:SS records
  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartTime = 0;
  let touchMoved = false;
  let lastTouchTapTime = 0;
  let lastTouchTapX = 0;
  let lastTouchTapY = 0;

  card.addEventListener(
    'touchstart',
    (e) => {
      if (!e.touches || e.touches.length !== 1) {
        touchMoved = true;
        lastTouchTapTime = 0;
        return;
      }
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchStartTime = performance.now();
      touchMoved = false;
    },
    { passive: true }
  );

  card.addEventListener(
    'touchmove',
    (e) => {
      if (touchMoved || !e.touches || e.touches.length !== 1) {
        touchMoved = true;
        return;
      }
      if (Math.hypot(e.touches[0].clientX - touchStartX, e.touches[0].clientY - touchStartY) > 12) {
        touchMoved = true;
      }
    },
    { passive: true }
  );

  card.addEventListener(
    'touchcancel',
    () => {
      touchMoved = true;
    },
    { passive: true }
  );

  card.addEventListener(
    'touchend',
    (e) => {
      if (touchMoved || !e.changedTouches || e.changedTouches.length !== 1) return;

      const nowTs = performance.now();
      if (nowTs - touchStartTime > 550) {
        lastTouchTapTime = 0;
        return;
      }

      const endX = e.changedTouches[0].clientX;
      const endY = e.changedTouches[0].clientY;
      const dt = nowTs - lastTouchTapTime;
      const dist = Math.hypot(endX - lastTouchTapX, endY - lastTouchTapY);

      if (dt >= 25 && dt <= 500 && dist <= 52) {
        lastTouchTapTime = 0;
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        openFlipCard(dateKey, y, m, d);
      } else {
        lastTouchTapTime = nowTs;
        lastTouchTapX = endX;
        lastTouchTapY = endY;
        selectDayForTooltip(dateKey, y, m, d);
      }
    },
    { passive: false }
  );

  // 4. Unified click handler (supports single-click tooltip & rapid two-click flip on iOS / trackpad / keyboard)
  let lastClickTs = 0;
  card.addEventListener('click', (e) => {
    e.stopPropagation();
    const nowTs = performance.now();
    const dt = nowTs - lastClickTs;

    if (dt >= 20 && dt <= 500) {
      lastClickTs = 0;
      openFlipCard(dateKey, y, m, d);
    } else {
      lastClickTs = nowTs;
      selectDayForTooltip(dateKey, y, m, d);
    }
  });
}

function createCalendar(targetYear, targetMonth) {
  if (!dom.calendar) return;
  dom.calendar.innerHTML = '';

  const daysInMonth = new Date(targetYear, targetMonth, 0).getDate();
  const today = new Date();

  // 1. Weekday Headers (Mon..Sun)
  WEEKDAYS_ZH.forEach((label, i) => {
    const el = document.createElement('div');
    el.classList.add('weekday');
    if (i === 5) el.classList.add('saturday');
    if (i === 6) el.classList.add('sunday');
    el.textContent = label;
    dom.calendar.appendChild(el);
  });

  // 2. Leading Empty Cells
  const firstDow = zellerCongruence(1, targetMonth, targetYear);
  const leadingEmptyCount = firstDow === 0 ? 6 : firstDow - 1;
  for (let i = 0; i < leadingEmptyCount; i++) {
    const empty = document.createElement('div');
    empty.classList.add('day', 'empty-day');
    if (i === 5) empty.classList.add('saturday');
    if (i === 6) empty.classList.add('sunday');
    dom.calendar.appendChild(empty);
  }

  // 3. Date Cards
  for (let d = 1; d <= daysInMonth; d++) {
    const dateKey = formatDateKey(targetYear, targetMonth, d);
    const dow = zellerCongruence(d, targetMonth, targetYear);
    const holidayMeta = getHolidayMeta(targetYear, targetMonth, d);

    const card = document.createElement('div');
    card.className = 'card';
    card.dataset.dateKey = dateKey;

    const innerCard = document.createElement('div');
    innerCard.className = 'inner-card';

    const frontFace = document.createElement('div');
    frontFace.className = 'card-face day';
    if (dow === 0 || dow === 6) frontFace.classList.add('weekend');
    if (dow === 6) {
      frontFace.classList.add('saturday');
      card.classList.add('saturday');
    }
    if (dow === 0) {
      frontFace.classList.add('sunday');
      card.classList.add('sunday');
    }
    if (holidayMeta.isHoliday) {
      frontFace.classList.add('is-holiday');
    }
    if (
      targetYear === today.getFullYear() &&
      targetMonth === today.getMonth() + 1 &&
      d === today.getDate()
    ) {
      frontFace.classList.add('today');
    }

    const divider = document.createElement('span');
    divider.className = 'half-divider';
    divider.setAttribute('aria-hidden', 'true');

    const dayNum = document.createElement('span');
    dayNum.className = 'day-num';
    dayNum.textContent = String(d);

    frontFace.append(divider, dayNum);

    if (holidayMeta.lunarName) {
      const lunarSpan = document.createElement('span');
      lunarSpan.className = 'lunar-name';
      lunarSpan.textContent = holidayMeta.lunarName;
      frontFace.appendChild(lunarSpan);
    }

    innerCard.appendChild(frontFace);
    card.appendChild(innerCard);
    dom.calendar.appendChild(card);

    attachCardInteractions(card, dateKey, targetYear, targetMonth, d);
    renderCardPunchState(card);
  }

  // 4. Trailing Empty Cells
  const remainder = (leadingEmptyCount + daysInMonth) % 7;
  if (remainder !== 0) {
    for (let i = 0; i < 7 - remainder; i++) {
      const trailing = document.createElement('div');
      trailing.classList.add('day', 'empty-day');
      const col = remainder + i;
      if (col === 5) trailing.classList.add('saturday');
      if (col === 6) trailing.classList.add('sunday');
      dom.calendar.appendChild(trailing);
    }
  }

  initFlipStageControls();
}

// ============================================================================
// 7. MONTH NAVIGATION & PUNCH DIALOG CONTROLS
// ============================================================================

function selectYearMonth(targetYear, targetMonth, options = {}) {
  let y = parseInt(targetYear, 10);
  let m = parseInt(targetMonth, 10);

  if (m > 12) {
    m = 1;
    y++;
  } else if (m < 1) {
    m = 12;
    y--;
  }

  if (y < CONFIG.MIN_YEAR) {
    y = CONFIG.MIN_YEAR;
    m = 1;
  } else if (y > CONFIG.MAX_YEAR) {
    y = CONFIG.MAX_YEAR;
    m = 12;
  }

  state.year = y;
  state.month = m;

  const yearSelect = document.getElementById('yearSelect');
  const monthSelect = document.getElementById('monthSelect');
  if (yearSelect) yearSelect.value = String(y);
  if (monthSelect) monthSelect.value = String(m);

  window.iosWheelPicker?.setValue(y, m, !options.fromWheel);

  closeAllFlippedCards();
  clearDaySelection();
  createCalendar(y, m);

  const cur = new Date();
  if (y === cur.getFullYear() && m === cur.getMonth() + 1) {
    renderHeaderCellContent(y, m, cur.getDate(), true);
  } else {
    renderHeaderCellContent(y, m, null, false);
  }
}

function initMonthPickerControls() {
  const yearSelect = document.getElementById('yearSelect');
  const monthSelect = document.getElementById('monthSelect');

  if (yearSelect && monthSelect) {
    yearSelect.innerHTML = Array.from({ length: CONFIG.MAX_YEAR - CONFIG.MIN_YEAR + 1 }, (_, i) => {
      const y = CONFIG.MIN_YEAR + i;
      return `<option value="${y}">${y}年</option>`;
    }).join('');
    monthSelect.innerHTML = Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${i + 1}月</option>`).join('');
    yearSelect.value = String(clamp(state.year, CONFIG.MIN_YEAR, CONFIG.MAX_YEAR));
    monthSelect.value = String(state.month);

    const onSelectChange = () => selectYearMonth(parseInt(yearSelect.value, 10), parseInt(monthSelect.value, 10));
    yearSelect.addEventListener('change', onSelectChange);
    monthSelect.addEventListener('change', onSelectChange);
  }

  const yearColumn = document.getElementById('iosYearColumn');
  const monthColumn = document.getElementById('iosMonthColumn');
  if (yearColumn && monthColumn) {
    window.iosWheelPicker = new IosWheelPicker({
      yearColumn,
      monthColumn,
      minYear: CONFIG.MIN_YEAR,
      maxYear: CONFIG.MAX_YEAR,
      initialYear: state.year,
      initialMonth: state.month,
      onSelect: (y, m) => selectYearMonth(y, m, { fromWheel: true }),
    });
  }

  document.getElementById('prevMonthBtn')?.addEventListener('click', () => selectYearMonth(state.year, state.month - 1));
  document.getElementById('nextMonthBtn')?.addEventListener('click', () => selectYearMonth(state.year, state.month + 1));
  document.getElementById('currentMonthBtn')?.addEventListener('click', () => {
    const cur = new Date();
    selectYearMonth(cur.getFullYear(), cur.getMonth() + 1);
  });
}

function openPunchDialog() {
  if (!dom.punchDialog || dom.punchDialog.open) return;
  closeAllFlippedCards();
  dom.punchDialog.returnValue = '';
  dom.punchDialog.showModal();
  updateClocks();
}

function initPunchDialogAndButtons() {
  const dialog = dom.punchDialog;
  if (dialog) {
    // Fallback for browsers without native <dialog closedby="any"> support
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = e.target === dialog && isOutside(e);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && e.target === dialog && isOutside(e)) {
          dialog.close();
        }
        pressedOutside = false;
      });
    }

    dialog.addEventListener('close', () => {
      const choice = dialog.returnValue;
      dialog.returnValue = '';
      if (choice === 'punch-in') {
        recordPunch('in');
      } else if (choice === 'punch-out') {
        recordPunch('out');
      } else if (window.innerWidth <= 480 || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
        const cur = getNow();
        const y = cur.getFullYear();
        const m = cur.getMonth() + 1;
        const d = cur.getDate();
        if (state.year === y && state.month === m) {
          selectDayForTooltip(formatDateKey(y, m, d), y, m, d);
        }
      }
    });
  }

  dom.quickPunchInBtn?.addEventListener('click', () => recordPunch('in'));
  dom.quickPunchOutBtn?.addEventListener('click', () => recordPunch('out'));

  // Tapping empty background outside calendar/controls dismisses mobile day selection & tooltip
  document.addEventListener('click', (e) => {
    if (e.target.closest('.card, .picker-container, #tooltip, #flipStageInner, #punchDialog')) return;
    if (state.selectedDayInfo) clearDaySelection();
  });

  window.addEventListener('resize', () => {
    if (dom.tooltip?.style.display === 'block') positionTooltip();
  });
}

// ============================================================================
// 8. AMBIENT STAGE LIGHTING & GLOBAL LISTENERS
// ============================================================================

(function initStageLighting() {
  const uiVal = document.getElementById('val');
  let intensity = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--light-intensity')) || 0.5;

  const setIntensity = (v) => {
    intensity = clamp(v, 0, 1);
    document.documentElement.style.setProperty('--light-intensity', intensity.toFixed(3));
    if (uiVal) uiVal.textContent = intensity.toFixed(2);
  };

  setIntensity(intensity);

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllFlippedCards();
    } else if (e.key === '+' || e.key === '=') {
      setIntensity(intensity + 0.05);
    } else if (e.key === '-' || e.key === '_') {
      setIntensity(intensity - 0.05);
    }
  });
})();

document.addEventListener('mousemove', (e) => {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const cur = performance.now();
  if (cur - state.lastTrailTime < 45) return;
  state.lastTrailTime = cur;

  const trail = document.createElement('div');
  trail.className = 'trail';
  trail.style.left = `${e.clientX}px`;
  trail.style.top = `${e.clientY}px`;
  document.body.appendChild(trail);
  setTimeout(() => trail.remove(), 600);
});

function checkDayChange() {
  const curDay = new Date().getDate();
  if (curDay !== state.initialDay) {
    state.initialDay = curDay;
    const cur = new Date();
    selectYearMonth(cur.getFullYear(), cur.getMonth() + 1);
  }
}

// ============================================================================
// 9. BOOTSTRAP
// ============================================================================

initMonthPickerControls();
createHeaderCell(state.year, state.month, state.day);
createCalendar(state.year, state.month);
initPunchDialogAndButtons();

// Connect to Firebase immediately if ready, or once module dispatches 'firebase-ready'
if (window.firebaseDB) {
  initFirebaseRealtimeSync();
} else {
  window.addEventListener('firebase-ready', initFirebaseRealtimeSync, { once: true });
}

// Prompt user whether they want to Punch In or Punch Out upon accessing the website
openPunchDialog();

setInterval(updateClocks, 1000);
setInterval(checkDayChange, CONFIG.DAY_CHECK_INTERVAL_MS);
