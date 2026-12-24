import { api } from '../api.js';
import { on, state } from '../state.js';
import { createMultiStationField, createStationField } from '../station-picker.js';
import { enhanceTimeInputs } from '../time-picker.js';
import { openRouteFavoritesMenu } from '../route-favorites.js';
import {
    addDaysStr,
    buildBuyUrl,
    dayLabel,
    downloadExportFile,
    esc,
    exportInterline,
    fmtTime,
    matchesClockRange,
    matchesDurationRange,
    money,
    normalizeDurationText,
    priceMapOf,
    saleHintHtml,
    seatInfo,
    shortDateCN,
    toast,
} from '../ui.js';

let rootEl = null;
let ctx = null;
let discoverDrawerEl = null;
let discoverKeyHandler = null;
let querySeq = 0;

const I = {
    from: null,
    to: null,
    middles: [],
    date: '',
    showWZ: false,
    limitedNum: 10,
    results: null,
    meta: null,
    loading: false,
    error: null,
    lastUpdated: 0,
    expanded: new Set(),
    fromPicker: null,
    toPicker: null,
    middlePicker: null,
    dateInput: null,
    els: {},
    filters: {
        flags: [],
        timeSlot: 'all',
        startFrom: '',
        startTo: '',
        arriveFrom: '',
        arriveTo: '',
        durationMin: '',
        durationMax: '',
        onlyAvailable: false,
        strictFrom: true,
        strictTo: true,
        strictMiddle: true,
        keywords: [],
        sort: 'startTime-asc',
    },
    expandedPanels: { time: false, duration: false },
    calendar: { signature: '', loading: false, days: [], meta: null, error: null },
    calendarActive: false,
    discover: {
        jobId: '',
        sig: '',
        routeText: '',
        status: 'idle',
        stage: '',
        doneCities: 0,
        totalCities: 0,
        requests: 0,
        stations: [],
        partial: false,
        cached: false,
        message: '',
        startedAt: 0,
        drawerOpen: false,
        picked: new Set(),
        timer: null,
    },
};

const FLAG_DEFS = [
    { flag: 'X', label: 'X' },
    { flag: 'G', label: 'G' },
    { flag: 'T', label: 'T' },
    { flag: 'K', label: 'K' },
    { flag: 'D', label: 'D' },
    { flag: 'C', label: 'C' },
    { flag: 'S', label: 'S' },
    { flag: 'Z', label: 'Z' },
    { flag: 'N', label: 'N' },
    { flag: 'V', label: 'V' },
    { flag: 'Y', label: 'Y' },
    { flag: 'O', label: '其他' },
    { flag: 'F', label: '复兴号' },
    { flag: 'I', label: '智能动车' },
];

const TRAIN_LETTER_FLAGS = ['X', 'G', 'T', 'K', 'D', 'C', 'S', 'Z', 'N', 'V', 'Y'];
const TIME_SLOTS = [
    { key: 'all', label: '全天', from: 0, to: 24 },
    { key: '0-6', label: '00-06', from: 0, to: 6 },
    { key: '6-12', label: '06-12', from: 6, to: 12 },
    { key: '12-18', label: '12-18', from: 12, to: 18 },
    { key: '18-24', label: '18-24', from: 18, to: 24 },
];

function transferLabel(plan) {
    if (plan.same_train) return { text: '同车换乘', cls: 'green' };
    if (plan.same_station) return { text: '同站换乘', cls: '' };
    return { text: '换站换乘', cls: 'gold' };
}

// 车次号可点击，跳转到时刻表的车次时刻表
function ttCodeLink(code, date) {
    const value = String(code || '').trim();
    if (!value) return '';
    return `<span class="code link" style="font-size:13px" data-timetable-code="${esc(value)}" data-timetable-date="${esc(date || '')}" title="在时刻表查看 ${esc(value)}">${esc(value)}</span>`;
}

// 车站名可点击，跳转到对应日期的时刻表-车站查询
function stationLink(name, code, date) {
    const value = String(name || '').trim();
    if (!value) return '';
    const day = date || '';
    return `<span class="station-link" data-station-timetable="${esc(value)}" data-station-code="${esc(
        String(code || '').trim().toUpperCase()
    )}" data-station-date="${esc(day)}" title="在时刻表查看 ${esc(value)} 站${day ? ` ${esc(day)}` : ''} 时刻表">${esc(value)}</span>`;
}

async function openStationTimetable(name, code, date) {
    const stationName = String(name || '').trim();
    if (!stationName) return;
    let stationCode = String(code || '').trim();
    if (!stationCode) {
        try {
            const data = await api(`/api/stations/search?q=${encodeURIComponent(stationName)}`);
            const items = data.items || [];
            const exact =
                items.find((it) => it.name === stationName) ||
                items.find((it) => it.name === stationName.replace(/站$/, ''));
            if (exact) stationCode = exact.code;
        } catch {
            // 忽略，退回按站名查询
        }
    }
    ctx?.navigate('timetable', {
        requery: {
            mode: 'station',
            station: { code: stationCode || stationName, name: stationName },
            date: date || I.date,
        },
    });
}

function keywordFilterDisplay(values) {
    if (!values || !values.length) return '车次 / 换乘站';
    if (values.length <= 2) return values.join(' + ');
    return `${values[0]} 等 ${values.length} 项`;
}

function computeFlags(plan) {
    const code = String(plan.start_train_code || '').toUpperCase();
    const set = new Set();
    const first = code.charAt(0);
    if (TRAIN_LETTER_FLAGS.includes(first)) set.add(first);
    else set.add('O');
    const tags = (plan.ticketList?.[0]?.dw_flag || []).concat(plan.ticketList?.[1]?.dw_flag || []);
    if (tags.includes('复兴号')) set.add('F');
    if (tags.includes('智能动车组')) set.add('I');
    return set;
}

function isSameStation(ticketName, ticketCode, stationRef) {
    if (!stationRef) return true;
    const codeA = String(ticketCode || '').toUpperCase();
    const codeB = String(stationRef.code || '').toUpperCase();
    if (codeA && codeB && codeA === codeB) return true;
    const normalize = (name) => String(name || '').replace(/\s+/g, '');
    return normalize(ticketName) === normalize(stationRef.name);
}

function strictFilterKey(name) {
    if (name === 'from') return 'strictFrom';
    if (name === 'to') return 'strictTo';
    return 'strictMiddle';
}

function planHasAvailableTickets(plan) {
    const legs = plan.ticketList || [];
    if (!legs.length) return false;
    return legs.every((leg) => (leg.prices || []).some((price) => seatInfo(price.num).available));
}

const planPriceCache = new WeakMap();

function cheapestSeat(prices) {
    if (!prices.length) return null;
    return prices.reduce((best, item) =>
        Number(item.price) < Number(best.price) ? item : best
    );
}

// 每条中转方案的最低价：全程有票时取各程最低可购价之和；否则依次退到可候补组合、任意席别参考价
function planLowestPrice(plan) {
    if (!plan || typeof plan !== 'object') return null;
    if (planPriceCache.has(plan)) return planPriceCache.get(plan);
    const legs = (plan.ticketList || []).filter(Boolean);
    if (!legs.length) {
        planPriceCache.set(plan, null);
        return null;
    }
    const legInfos = legs.map((leg) => {
        const prices = (leg.prices || []).filter((p) => Number(p.price) > 0);
        return {
            availBest: cheapestSeat(prices.filter((p) => seatInfo(p.num).available)),
            waitBest: cheapestSeat(prices.filter((p) => String(p.num ?? '').trim() === '候补')),
            anyBest: cheapestSeat(prices),
        };
    });
    let kind = 'available';
    let picks = legInfos.map((x) => x.availBest);
    if (!picks.every(Boolean)) {
        kind = 'waitlist';
        picks = legInfos.map((x) => x.availBest || x.waitBest);
        if (!picks.every(Boolean)) {
            kind = 'reference';
            picks = legInfos.map((x) => x.anyBest);
            if (!picks.every(Boolean)) {
                planPriceCache.set(plan, null);
                return null;
            }
        }
    }
    const totalRaw = picks.reduce((sum, p) => sum + Number(p.price), 0);
    const info = {
        total: Math.round(totalRaw * 10) / 10,
        kind,
        seats: picks.map((p) => p.seat_name || ''),
        detail: picks
            .map((p) => `${p.seat_name || '席别'} ${money(p.price)}`)
            .join(' + ') + ` = ${money(Math.round(totalRaw * 10) / 10)}`,
    };
    planPriceCache.set(plan, info);
    return info;
}

function lowestPriceHtml(plan, isLowest = false) {
    const info = planLowestPrice(plan);
    if (!info) return '<span class="station">—</span>';
    const kindText =
        info.kind === 'available' ? '全程有票最低价' : info.kind === 'waitlist' ? '候补最低价' : '参考最低价（当前无票）';
    const tags = [];
    // 只在当前筛选结果里价格最低的方案上标“最低”；候补/无票这类状态仍单独标注
    if (isLowest) tags.push('<span class="pp-tag low" title="当前筛选条件下价格最低的方案">最低</span>');
    if (info.kind !== 'available') {
        tags.push(
            `<span class="pp-tag ${info.kind === 'waitlist' ? 'hou' : 'no'}">${info.kind === 'waitlist' ? '候补' : '无票'}</span>`
        );
    }
    return `<div class="plan-price ${info.kind}" title="${esc(`${kindText}：${info.detail}`)}">
        <div class="pp-line"><span class="pp-num">${money(info.total)}</span>${tags.join('')}</div>
        <div class="pp-seats">${esc(info.seats.filter(Boolean).join(' + '))}</div>
    </div>`;
}

// 当前筛选条件（车次字头、时段、精确时间、总历时、只看有票、严格筛选、关键词）过滤 + 排序
function filterAndSortPlans(results, f, meta) {
    if (!results) return [];
    const slot = TIME_SLOTS.find((s) => s.key === f.timeSlot) || TIME_SLOTS[0];
    let list = results.filter((plan) => {
        if (f.flags.length) {
            const flags = computeFlags(plan);
            if (!f.flags.some((flag) => flags.has(flag))) return false;
        }
        const hour = parseInt(String(plan.start_time || '00:00').split(':')[0], 10) || 0;
        if (hour < slot.from || hour >= slot.to) return false;
        if (!matchesClockRange(plan.start_time, f.startFrom, f.startTo)) return false;
        if (!matchesClockRange(plan.arrive_time, f.arriveFrom, f.arriveTo)) return false;
        if (!matchesDurationRange(plan.lishi, f.durationMin, f.durationMax)) return false;
        if (f.onlyAvailable && !planHasAvailableTickets(plan)) return false;
        if (meta) {
            const legs = plan.ticketList || [];
            const firstLeg = legs[0] || {};
            const lastLeg = legs[legs.length - 1] || {};
            if (
                f.strictFrom &&
                !isSameStation(
                    firstLeg.from_station || plan.from_station_name,
                    firstLeg.from_station_telecode || plan.from_station_code,
                    meta.from
                )
            ) {
                return false;
            }
            if (
                f.strictTo &&
                !isSameStation(
                    lastLeg.to_station || plan.end_station_name,
                    lastLeg.to_station_telecode || plan.end_station_code,
                    meta.to
                )
            ) {
                return false;
            }
            if (f.strictMiddle && meta.middles?.length) {
                const matchesMiddle = meta.middles.some((station) =>
                    isSameStation(plan.middle_station_name, plan.middle_station_code, station)
                );
                if (!matchesMiddle) return false;
            }
        }
        if (f.keywords.length) {
            const codes = [
                plan.start_train_code,
                ...(plan.ticketList || []).map((t) => t.start_train_code),
            ];
            const matchesKeyword = f.keywords.some(
                (value) => codes.includes(value) || plan.middle_station_name === value
            );
            if (!matchesKeyword) return false;
        }
        return true;
    });
    const dir = f.sort.endsWith('-desc') ? -1 : 1;
    const field = f.sort.replace(/-(asc|desc)$/, '');
    list = list.slice().sort((a, b) => {
        let cmp = 0;
        if (field === 'startTime') {
            cmp = `${a.start_date} ${a.start_time}`.localeCompare(`${b.start_date} ${b.start_time}`);
        } else if (field === 'arriveTime') {
            cmp = `${a.arrive_date} ${a.arrive_time}`.localeCompare(`${b.arrive_date} ${b.arrive_time}`);
        } else if (field === 'duration') {
            cmp = String(a.lishi).localeCompare(String(b.lishi));
        } else if (field === 'price') {
            const pa = planLowestPrice(a);
            const pb = planLowestPrice(b);
            const va = pa ? pa.total : Number.POSITIVE_INFINITY;
            const vb = pb ? pb.total : Number.POSITIVE_INFINITY;
            cmp = va === vb ? 0 : va < vb ? -1 : 1;
        }
        if (cmp === 0) cmp = String(a.start_time).localeCompare(String(b.start_time));
        return cmp * dir;
    });
    return list;
}

function getFilteredPlans() {
    if (!I.results) return [];
    return filterAndSortPlans(I.results, I.filters, I.meta);
}

// 日期卡片用的汇总：有全程有票的方案时只报「有票」的最低价（候补再便宜也不代表有票）；
// 没有全程有票方案才退到候补最低价，最后才是无票参考价。方案范围与筛选条件完全取自下方列表。
function lowestPriceSummary(plans) {
    const bestByKind = { available: null, waitlist: null, reference: null };
    for (const plan of plans || []) {
        const info = planLowestPrice(plan);
        if (!info) continue;
        const kind = bestByKind[info.kind] !== undefined ? info.kind : 'reference';
        const cur = bestByKind[kind];
        if (!cur || info.total < cur.total) {
            bestByKind[kind] = { total: info.total, kind };
        }
    }
    return bestByKind.available || bestByKind.waitlist || bestByKind.reference || null;
}

// 当前筛选条件下卡片汇总用的最低价（选中日期卡片与 7 日价格条共用）
function filteredLowestPriceInfo() {
    if (!I.results || !I.results.length) return null;
    return lowestPriceSummary(getFilteredPlans());
}

function legCompactHtml(leg) {
    if (!leg) return `<td><span class="station">—</span></td>`;
    const prices = (leg.prices || []).slice(0, 8);
    const seats = prices
        .map((p) => {
            const info = seatInfo(p.num);
            return `<span class="seat-chip" title="${esc(p.seat_name)} ${esc(info.full)} ${money(p.price)}">
                <span class="sc-name">${esc(p.seat_name)}</span>
                <span class="sc-price">${money(p.price)}</span>
                <span class="st ${info.kind}">${esc(info.short)}</span>
            </span>`;
        })
        .join('');
    return `<td><div class="leg-compact">
        <div class="leg-head"><span class="leg-code">${ttCodeLink(leg.start_train_code, leg.start_date || I.date)}</span><span class="leg-time">${esc(leg.start_time)} → ${esc(leg.arrive_time)}</span>${saleHintHtml(leg, true)}</div>
        <div class="leg-seats">${seats || '<span class="station">—</span>'}</div>
    </div></td>`;
}

function planDetailHtml(plan) {
    const legs = plan.ticketList || [];
    const planDate = plan.start_date || I.date;
    return `<tr class="detail-row"><td colspan="8"><div class="detail-panel">
      <div style="margin-bottom:4px">换乘站：<b style="color:var(--text)">${stationLink(
          plan.middle_station_name,
          plan.middle_station_code,
          plan.middle_date || planDate
      )}</b> · 换乘等待 ${esc(plan.wait_time || '--')} · 总历时 ${esc(plan.lishi || '--')} · 换乘类型 ${esc(transferLabel(plan).text)}</div>
      ${legs
          .map((leg, idx) => {
              const prices = leg.prices || [];
              const legDate = leg.start_date || planDate;
              return `<div class="leg-title">第 ${idx + 1} 程：${ttCodeLink(leg.start_train_code, legDate)} ${stationLink(
                  leg.from_station,
                  leg.from_station_telecode,
                  legDate
              )} ${esc(leg.start_time)} → ${stationLink(leg.to_station, leg.to_station_telecode, leg.arrive_date || legDate)} ${esc(
                  leg.arrive_time
              )}（历时 ${esc(leg.lishi)}）${saleHintHtml(leg, true)}</div>
              <table class="leg-table"><thead><tr><th>席别</th><th>票价</th><th>余票</th></tr></thead><tbody>
                ${prices
                    .map((p) => {
                        const info = seatInfo(p.num);
                        return `<tr><td>${esc(p.seat_name)}</td><td>${money(p.price)}</td><td><span class="st ${info.kind}">${esc(info.full)}</span></td></tr>`;
                    })
                    .join('') || '<tr><td colspan="3" class="station">暂无席别数据</td></tr>'}
              </tbody></table>`;
          })
          .join('')}
    </div></td></tr>`;
}

function renderTable() {
    const box = I.els.table;
    if (!box) return;
    // 列表变化时同步刷新日期卡片（选中日期用当前筛选结果的最低价回填）
    renderCalendar();
    renderKeywordOptions();
    if (I.error) {
        box.innerHTML = `<div class="error-box">${esc(I.error)}</div>`;
        return;
    }
    if (!I.results && I.loading) {
        box.innerHTML = `<div class="empty"><span class="spinner"></span> 正在查询 12306 中转方案…</div>`;
        return;
    }
    if (!I.results) {
        box.innerHTML = `<div class="empty"><div class="big">选择出发站、到达站和日期查询中转方案</div>中转站可选（可多选）：留空按 12306 官方推荐查询；也可以手动输入多个中转站，或点击中转输入框旁的「搜索更多中转站」查找后多选（为避免触发风控会放慢搜索速度，预计 30–60 秒）。</div>`;
        return;
    }
    const filtered = getFilteredPlans();
    I.filtered = filtered;
    if (!filtered.length) {
        const strictParts = [];
        if (I.filters.strictFrom) strictParts.push('出发');
        if (I.filters.strictTo) strictParts.push('到达');
        if (I.filters.strictMiddle && I.meta?.middles?.length) strictParts.push('中转');
        const strictHint = strictParts.length
            ? `（当前启用了严格筛选：${strictParts.join(' + ')}，可尝试关闭它以包含附近车站）`
            : '';
        const hintText = I.results.length
            ? `试试放宽筛选条件${esc(strictHint)}或换一天查询。`
            : strictParts.length
              ? `当前启用了严格筛选（${esc(strictParts.join(' + '))}），当天没有严格符合条件的方案，可关闭严格筛选或换一天/换路线试试；也可以点「搜索更多中转站」按当前严格条件查找可选中转站。`
              : '当天未查到可衔接的中转方案，换个日期或路线试试。';
        box.innerHTML = `<div class="empty"><div class="big">没有符合条件的中转方案</div>${hintText}</div>`;
        return;
    }
    const buyUrl = buildBuyUrl(I.meta.from.name, I.meta.from.code, I.meta.to.name, I.meta.to.code, I.date);
    let cheapestTotal = null;
    for (const plan of filtered) {
        const priceInfo = planLowestPrice(plan);
        if (priceInfo && (cheapestTotal === null || priceInfo.total < cheapestTotal)) {
            cheapestTotal = priceInfo.total;
        }
    }
    const rows = filtered
        .map((plan, idx) => {
            const key = `${plan.start_date}|${plan.start_time}|${plan.start_train_code}|${plan.middle_station_name}|${plan.arrive_time}|${idx}`;
            const expanded = I.expanded.has(key);
            const tr = transferLabel(plan);
            const legs = plan.ticketList || [];
            const legCells = [0, 1].map((i) => legCompactHtml(legs[i])).join('');
            const dateLine = `${plan.start_date}${plan.arrive_date && plan.arrive_date !== plan.start_date ? ' → ' + esc(plan.arrive_date) : ''} · 历时 ${esc(plan.lishi)}`;
            const planPrice = planLowestPrice(plan);
            const isLowest = cheapestTotal !== null && planPrice && planPrice.total === cheapestTotal;
            const fromDate = plan.start_date || I.date;
            const middleDate = plan.middle_date || (legs[0] && legs[0].arrive_date) || fromDate;
            const endDate = plan.arrive_date || fromDate;
            const row = `<tr class="data-row ${expanded ? 'selected' : ''}" data-key="${esc(key)}">
                <td><div class="time" style="font-size:13px">${esc(plan.start_time)} → ${esc(plan.arrive_time)}</div><div class="station">${dateLine}</div></td>
                <td><div class="route-line">${stationLink(plan.from_station_name, plan.from_station_code, fromDate)} → ${stationLink(
                    plan.middle_station_name,
                    plan.middle_station_code,
                    middleDate
                )} → ${stationLink(plan.end_station_name, plan.end_station_code, endDate)}</div></td>
                <td class="plan-price-cell">${lowestPriceHtml(plan, isLowest)}</td>
                <td><div class="transfer-cell"><span class="tg ${tr.cls}">${esc(tr.text)}</span><span class="station">等待 ${esc(plan.wait_time || '--')}</span></div></td>
                <td>${legs.map((l) => ttCodeLink(l.start_train_code, l.start_date || plan.start_date || I.date)).join(' → ')}</td>
                ${legCells}
                <td class="ops">
                  <button data-action="toggle" data-key="${esc(key)}">${expanded ? '收起' : '展开'}</button>
                  <a href="${esc(buyUrl)}" target="_blank" rel="noopener noreferrer">12306</a>
                </td>
            </tr>`;
            return expanded ? row + planDetailHtml(plan) : row;
        })
        .join('');
    box.innerHTML = `<table class="grid interline-table ${state.settings.density === 'comfortable' ? 'comfortable' : 'dense'}">
      <thead><tr><th>出发 / 到达</th><th>路线</th><th>最低价</th><th>换乘</th><th>车次</th><th>第一程</th><th>第二程</th><th>操作</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function calendarRange(selected) {
    const today = state.today;
    const latest = addDaysStr(today, 14);
    let start = addDaysStr(selected, -3);
    if (start < today) start = today;
    if (start > latest) start = addDaysStr(latest, -6);
    if (start < today) start = today;
    let end = addDaysStr(start, 6);
    if (end > latest) end = latest;
    return { start, end };
}

// 7 日价格条查询签名（不含日期范围）：这些参数会改变服务端返回的方案集合
function calendarQuerySig() {
    const middleCodes = (I.middles || []).map((m) => m.code).join(',');
    const strictMiddle = Boolean(middleCodes && I.filters.strictMiddle);
    return `${I.from.code}|${I.to.code}|${middleCodes}|${I.showWZ ? '1' : '0'}|${
        strictMiddle ? '1' : '0'
    }|${I.filters.strictFrom ? '1' : '0'}|${I.filters.strictTo ? '1' : '0'}|${
        I.filters.onlyAvailable ? '1' : '0'
    }|${I.limitedNum}`;
}

// 7 日价格条客户端缓存：key = 查询签名|日期，值 = { date, plans, meta, error }
const calendarPlanCache = new Map();
const CALENDAR_PLAN_CACHE_LIMIT = 140;
function putCalendarPlanCache(key, day) {
    calendarPlanCache.set(key, day);
    while (calendarPlanCache.size > CALENDAR_PLAN_CACHE_LIMIT) {
        const oldest = calendarPlanCache.keys().next().value;
        if (oldest === undefined) break;
        calendarPlanCache.delete(oldest);
    }
}

function calendarDatesInRange(range) {
    const dates = [];
    let cursor = range.start;
    while (cursor <= range.end) {
        dates.push(cursor);
        cursor = addDaysStr(cursor, 1);
    }
    return dates;
}

function cardInfoFromLowest(lowest) {
    const kindText = { available: '有票', waitlist: '候补', reference: '无票' };
    const kindCls = { available: '', waitlist: 'hou', reference: 'none' };
    const kind = kindText[lowest.kind] ? lowest.kind : 'reference';
    let tip;
    if (kind === 'available') tip = `当前筛选条件下全程有票最低价：${money(lowest.total)}`;
    else if (kind === 'waitlist') tip = `当前筛选条件下没有全程有票的方案，候补最低价：${money(lowest.total)}`;
    else tip = `当前筛选条件下无有票/候补方案，参考最低价：${money(lowest.total)}`;
    return {
        price: money(lowest.total),
        text: kindText[kind],
        cls: kindCls[kind],
        tip,
    };
}

// 选中日期：完全依据下方列表（当前筛选条件下的有票最低价/状态），不依赖 7 日价格条
function activeDayCardInfo() {
    if (I.loading) return { price: '--', text: '查询中…', cls: '', tip: '', pending: true };
    if (I.error) return { price: '--', text: '查询失败', cls: 'err', tip: I.error };
    if (!I.results || !I.meta || I.meta.date !== I.date) {
        return { price: '--', text: '待查询', cls: 'none', tip: '' };
    }
    const lowest = filteredLowestPriceInfo();
    if (!lowest) return { price: '--', text: '无方案', cls: 'none', tip: '当前筛选条件下没有方案' };
    return cardInfoFromLowest(lowest);
}

// 其他日期：用该日方案 + 当前筛选条件，按与下方列表完全相同的过滤/最低价规则算卡片
function calendarDayCardInfo(day) {
    if (!day) return null;
    const plans = day.plans || [];
    if (day.error && !plans.length) {
        return { price: '--', text: '查询失败', cls: 'err', tip: day.error };
    }
    const filtered = filterAndSortPlans(plans, I.filters, day.meta || I.meta);
    const lowest = lowestPriceSummary(filtered);
    if (!lowest) {
        return {
            price: '--',
            text: '无方案',
            cls: 'none',
            tip: plans.length ? '当前筛选条件下没有方案' : '当天未查到中转方案',
        };
    }
    return cardInfoFromLowest(lowest);
}

function renderCalendar() {
    const box = I.els.calendar;
    if (!box) return;
    if (!I.calendarActive || !I.from || !I.to) {
        box.innerHTML = '';
        return;
    }
    const range = calendarRange(I.date);
    const qsig = calendarQuerySig();
    const sig = `${qsig}|${range.start}|${range.end}`;
    const activeSig = I.calendar.signature === sig;
    const dayByDate = new Map();
    if (activeSig) {
        for (const day of I.calendar.days || []) dayByDate.set(day.date, day);
    }
    const dates = calendarDatesInRange(range);
    box.innerHTML = `<div class="daystrip">${dates
        .map((date) => {
            let info;
            if (date === I.date) {
                info = activeDayCardInfo();
            } else {
                const day = dayByDate.get(date) || calendarPlanCache.get(`${qsig}|${date}`) || null;
                if (day) {
                    info = calendarDayCardInfo(day);
                } else {
                    // 还没轮到这一天 / 正在查询：先显示查询中，返回后只更新这一张
                    info = { price: '--', text: '查询中…', cls: '', tip: '', pending: true };
                }
            }
            return `<div class="day ${date === I.date ? 'active' : ''} ${
                info.pending ? 'loading' : ''
            }" data-date="${date}" title="${esc(info.tip || '')}">
                <small>${shortDateCN(date)} ${esc(dayLabel(date, state.today))}</small>
                <strong>${esc(info.price)}</strong>
                <span class="${info.cls || ''}">${esc(info.text)}</span>
            </div>`;
        })
        .join('')}</div>`;
}

// 逐日加载 7 日价格条：某一天返回就只更新那一张卡片，不再整排一起等
async function loadCalendar({ force = false } = {}) {
    if (!I.calendarActive || !I.from || !I.to) return;
    const range = calendarRange(I.date);
    const dates = calendarDatesInRange(range);
    const qsig = calendarQuerySig();
    const sig = `${qsig}|${range.start}|${range.end}`;
    const middleCodes = (I.middles || []).map((m) => m.code);
    const strictMiddle = Boolean(middleCodes.length && I.filters.strictMiddle);
    const strictFrom = Boolean(I.filters.strictFrom);
    const strictTo = Boolean(I.filters.strictTo);
    const onlyAvailable = Boolean(I.filters.onlyAvailable);
    if (force) {
        for (const date of dates) calendarPlanCache.delete(`${qsig}|${date}`);
    }
    if (I.calendar.signature !== sig) {
        const cachedDays = [];
        for (const date of dates) {
            const hit = calendarPlanCache.get(`${qsig}|${date}`);
            if (hit) cachedDays.push(hit);
        }
        I.calendar = { signature: sig, loading: false, days: cachedDays };
    }
    if (I.calendar.loading) {
        renderCalendar();
        return;
    }
    const have = new Map((I.calendar.days || []).map((day) => [day.date, day]));
    const missing = dates.filter((date) => {
        const day = have.get(date);
        return !day || (day.error && !(day.plans || []).length);
    });
    if (!missing.length) {
        renderCalendar();
        return;
    }
    I.calendar.loading = true;
    renderCalendar();
    for (const date of missing) {
        if (I.calendar.signature !== sig) return;
        let day = null;
        try {
            const data = await api('/api/interline-price-calendar', {
                method: 'POST',
                body: {
                    from: I.from.code,
                    to: I.to.code,
                    middleStation: middleCodes.length === 1 ? middleCodes[0] : '',
                    middleStations: middleCodes,
                    strictFrom,
                    strictTo,
                    strictMiddle,
                    showWZ: I.showWZ,
                    onlyAvailable,
                    startDate: date,
                    endDate: date,
                    limitedNum: I.limitedNum,
                },
            });
            if (I.calendar.signature !== sig) return;
            const raw = (data.days || [])[0];
            day = {
                date,
                plans: (raw && raw.plans) || [],
                error: raw && raw.error ? raw.error : '',
                meta: {
                    from: data.from,
                    to: data.to,
                    middles: (Array.isArray(data.middles) ? data.middles : []).map((m) => ({
                        code: m.code,
                        name: m.name || m.code,
                    })),
                    date,
                },
            };
        } catch (error) {
            if (I.calendar.signature !== sig) return;
            day = { date, plans: [], error: error.message || String(error), meta: null };
        }
        if (I.calendar.signature !== sig) return;
        putCalendarPlanCache(`${qsig}|${date}`, day);
        const rest = (I.calendar.days || []).filter((item) => item.date !== date);
        I.calendar.days = [...rest, day].sort((a, b) => a.date.localeCompare(b.date));
        renderCalendar();
    }
    if (I.calendar.signature === sig) {
        I.calendar.loading = false;
        renderCalendar();
    }
}

function renderStatus() {
    const el = I.els.status;
    if (!el) return;
    const total = I.results ? I.results.length : 0;
    const filtered = getFilteredPlans();
    const updateText = I.loading
        ? '正在刷新…'
        : I.lastUpdated
          ? `数据更新于 ${fmtTime(I.lastUpdated)}`
          : '尚未查询';
    el.innerHTML = `<span><i class="dot"></i>${esc(updateText)}</span>
      <span>共 <span class="count">${total}</span> 个方案，已筛出 <span class="count">${filtered.length}</span> 个</span>
      <div class="right"><span>导出：<button class="btn link" data-action="export-csv">CSV</button> / <button class="btn link" data-action="export-json">JSON</button></span></div>`;
}

function keywordOptionsFromResults() {
    const trains = [];
    const stations = [];
    const seenTrains = new Set();
    const seenStations = new Set();
    for (const plan of I.results || []) {
        const codes = [plan.start_train_code, ...(plan.ticketList || []).map((t) => t.start_train_code)];
        for (const code of codes) {
            if (code && !seenTrains.has(code)) {
                seenTrains.add(code);
                trains.push(code);
            }
        }
        const station = plan.middle_station_name;
        if (station && !seenStations.has(station)) {
            seenStations.add(station);
            stations.push(station);
        }
    }
    return { trains, stations };
}

function keywordSignature() {
    const { trains, stations } = keywordOptionsFromResults();
    return `${trains.join('|')}##${stations.join('|')}`;
}

function updateKeywordTrigger() {
    const multi = I.els.filterbar?.querySelector('[data-keyword-multi]');
    if (!multi) return;
    const values = I.filters.keywords || [];
    const valueEl = multi.querySelector('[data-keyword-value]');
    const trigger = multi.querySelector('[data-keyword-trigger]');
    if (valueEl) valueEl.textContent = keywordFilterDisplay(values);
    if (trigger) {
        trigger.classList.toggle('active', values.length > 0);
        trigger.title = values.length
            ? `已选：${values.join('、')}（点击修改）`
            : '从当前中转方案结果中选择车次或换乘站（可多选）';
    }
}

function renderKeywordOptions() {
    const multi = I.els.filterbar?.querySelector('[data-keyword-multi]');
    if (!multi) return;
    const box = multi.querySelector('[data-keyword-options]');
    if (!box) return;
    if (multi.dataset.optionsSignature !== keywordSignature()) {
        const { trains, stations } = keywordOptionsFromResults();
        const selected = new Set(I.filters.keywords || []);
        if (!trains.length && !stations.length) {
            box.innerHTML = `<div class="ms-empty">${I.results ? '当前查询结果为空，没有可选车次或换乘站' : '查询后可从结果中选择车次或换乘站'}</div>`;
        } else {
            const renderOptions = (items) =>
                items
                    .map(
                        (value) =>
                            `<label class="ms-option ${selected.has(value) ? 'checked' : ''}"><input type="checkbox" data-keyword-option value="${esc(value)}" ${selected.has(value) ? 'checked' : ''}><span>${esc(value)}</span></label>`
                    )
                    .join('');
            box.innerHTML = `${
                trains.length
                    ? `<div class="ms-group-title">车次（${trains.length}）</div><div class="kw-grid">${renderOptions(trains)}</div>`
                    : ''
            }${
                stations.length
                    ? `<div class="ms-group-title">换乘站（${stations.length}）</div><div class="kw-grid">${renderOptions(stations)}</div>`
                    : ''
            }`;
        }
        multi.dataset.optionsSignature = keywordSignature();
    }
    const selected = new Set(I.filters.keywords || []);
    box.querySelectorAll('[data-keyword-option]').forEach((checkbox) => {
        checkbox.checked = selected.has(checkbox.value);
        checkbox.closest('.ms-option')?.classList.toggle('checked', checkbox.checked);
    });
    updateKeywordTrigger();
}

function formatClockRangeSummary(from, to) {
    const start = String(from || '').trim();
    const end = String(to || '').trim();
    if (start && end) return `${start}–${end}`;
    if (start) return `${start} 起`;
    if (end) return `至 ${end}`;
    return '';
}

function timeFilterSummary(filters) {
    const parts = [];
    const start = formatClockRangeSummary(filters.startFrom, filters.startTo);
    const arrive = formatClockRangeSummary(filters.arriveFrom, filters.arriveTo);
    if (start) parts.push(`出发 ${start}`);
    if (arrive) parts.push(`到达 ${arrive}`);
    return parts.join(' · ') || '不限';
}

function durationFilterSummary(filters) {
    const min = normalizeDurationText(filters.durationMin);
    const max = normalizeDurationText(filters.durationMax);
    if (min && max) return `${min}–${max}`;
    if (min) return `≥ ${min}`;
    if (max) return `≤ ${max}`;
    return '不限';
}

function syncCollapsibleFilters(box) {
    if (!box) return;
    const summaries = {
        time: timeFilterSummary(I.filters),
        duration: durationFilterSummary(I.filters),
    };
    for (const key of ['time', 'duration']) {
        const toggle = box.querySelector(`[data-toggle-filter="${key}"]`);
        const body = box.querySelector(`[data-filter-body="${key}"]`);
        if (!toggle) continue;
        const expanded = Boolean(I.expandedPanels[key]);
        toggle.setAttribute('aria-expanded', String(expanded));
        if (body) body.hidden = !expanded;
        const summaryEl = toggle.querySelector('[data-filter-summary]');
        const summary = summaries[key];
        if (summaryEl) summaryEl.textContent = summary;
        toggle.classList.toggle('has-value', summary !== '不限');
    }
}

function updateFilterControls() {
    const bar = I.els.filterbar;
    if (!bar) return;
    bar.querySelectorAll('[data-flag]').forEach((btn) => {
        const flag = btn.dataset.flag;
        btn.classList.toggle('on', flag === '' ? I.filters.flags.length === 0 : I.filters.flags.includes(flag));
    });
    bar.querySelectorAll('[data-slot]').forEach((btn) => {
        btn.classList.toggle('on', btn.dataset.slot === I.filters.timeSlot);
    });
    bar.querySelectorAll('[data-strict]').forEach((btn) => {
        const key = strictFilterKey(btn.dataset.strict);
        btn.classList.toggle('on', Boolean(I.filters[key]));
    });
    const onlyAvailableCb = bar.querySelector('[data-only-available]');
    if (onlyAvailableCb) onlyAvailableCb.checked = Boolean(I.filters.onlyAvailable);
    updateKeywordTrigger();
    const sortSel = bar.querySelector('[data-sort]');
    if (sortSel) sortSel.value = I.filters.sort;
    const timeBindings = [
        ['[data-start-from]', 'startFrom'],
        ['[data-start-to]', 'startTo'],
        ['[data-arrive-from]', 'arriveFrom'],
        ['[data-arrive-to]', 'arriveTo'],
    ];
    for (const [selector, key] of timeBindings) {
        const input = bar.querySelector(selector);
        if (input && document.activeElement !== input) input.value = I.filters[key] || '';
    }
    const durationBindings = [
        ['[data-duration-min]', 'durationMin'],
        ['[data-duration-max]', 'durationMax'],
    ];
    for (const [selector, key] of durationBindings) {
        const input = bar.querySelector(selector);
        if (input && document.activeElement !== input) input.value = I.filters[key] || '';
    }
    syncCollapsibleFilters(bar);
}

function stopDiscoverPolling() {
    if (I.discover.timer) {
        clearTimeout(I.discover.timer);
        I.discover.timer = null;
    }
}

function removeDiscoverDrawer() {
    I.discover.drawerOpen = false;
    if (discoverDrawerEl) {
        discoverDrawerEl.remove();
        discoverDrawerEl = null;
    }
    if (discoverKeyHandler) {
        document.removeEventListener('keydown', discoverKeyHandler);
        discoverKeyHandler = null;
    }
}

function closeDiscoverDrawer() {
    I.discover.drawerOpen = false;
    if (discoverDrawerEl) {
        discoverDrawerEl.remove();
        discoverDrawerEl = null;
    }
    if (discoverKeyHandler) {
        document.removeEventListener('keydown', discoverKeyHandler);
        discoverKeyHandler = null;
    }
}

function ensureDiscoverDrawer() {
    if (discoverDrawerEl && discoverDrawerEl.isConnected) return discoverDrawerEl;
    const el = document.createElement('div');
    el.className = 'drawer-root';
    el.innerHTML = `<div class="drawer-mask" data-drawer-close></div>
      <aside class="side-drawer" role="dialog" aria-modal="true" aria-label="搜索更多中转站">
        <div class="drawer-head">
          <div>
            <h3>搜索更多中转站</h3>
            <div class="drawer-sub" data-drawer-sub></div>
          </div>
          <button type="button" class="drawer-close" data-drawer-close aria-label="关闭">×</button>
        </div>
        <div class="drawer-body">
          <div class="drawer-warn">
            <div class="dw-title">为避免触发 12306 风控，需要多等一会儿</div>
            <div class="dw-text" data-drawer-warn></div>
          </div>
          <div data-drawer-content></div>
        </div>
      </aside>`;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
        if (e.target.closest('[data-drawer-close]')) {
            closeDiscoverDrawer();
            return;
        }
        const stationBtn = e.target.closest('[data-discover-station]');
        if (stationBtn) {
            toggleDiscoveredStation(stationBtn.dataset.discoverStation, stationBtn);
            return;
        }
        if (e.target.closest('[data-discover-apply]')) {
            applyDiscoveredSelection();
            return;
        }
        if (e.target.closest('[data-discover-retry]')) {
            void openDiscoverSearch(true);
        }
    });
    discoverKeyHandler = (e) => {
        if (e.key === 'Escape' && I.discover.drawerOpen) closeDiscoverDrawer();
    };
    document.addEventListener('keydown', discoverKeyHandler);
    discoverDrawerEl = el;
    return el;
}

function renderDiscoverDrawer() {
    if (!I.discover.drawerOpen) return;
    const el = ensureDiscoverDrawer();
    const sub = el.querySelector('[data-drawer-sub]');
    if (sub) sub.textContent = I.discover.routeText || '';
    const warn = el.querySelector('[data-drawer-warn]');
    if (warn) {
        warn.textContent =
            '本次会逐个城市验证直达车，每两次 12306 请求间隔约 1.2 秒。预计需要 30–60 秒（遇到限流重试会更久）。请保持页面打开，不要重复点击或频繁切换日期；关闭侧栏后搜索仍会在后台继续，再次点击「搜索更多中转站」可查看结果。';
    }
    const content = el.querySelector('[data-drawer-content]');
    if (!content) return;
    const d = I.discover;
    if (d.status === 'idle' || d.status === 'starting') {
        content.innerHTML = `<div class="discover-progress">
          <div class="discover-bar indeterminate"><span></span></div>
          <div class="discover-stage"><span class="spinner"></span>${esc(d.stage || '正在创建搜索任务…')}</div>
        </div>`;
        return;
    }
    if (d.status === 'running') {
        const total = d.totalCities || 0;
        const done = Math.min(d.doneCities || 0, total || d.doneCities || 0);
        const pct = total ? Math.max(4, Math.round((done / total) * 100)) : 0;
        const elapsed = d.startedAt ? Math.max(0, Math.round((Date.now() - d.startedAt) / 1000)) : 0;
        content.innerHTML = `<div class="discover-progress">
          <div class="discover-bar ${total ? '' : 'indeterminate'}"><span style="width:${total ? pct : 35}%"></span></div>
          <div class="discover-stage"><span class="spinner"></span>${esc(d.stage || '正在搜索…')}</div>
          <div class="discover-meta">
            <span>候选城市 ${total ? `${done} / ${total}` : '读取中'}</span>
            <span>已发出 ${d.requests} 次 12306 请求</span>
            <span>已等待 ${elapsed} 秒</span>
          </div>
          <div class="discover-note">放慢速度是为了避免被 12306 判定为高频访问，完成后会在这里列出找到的中转站。</div>
        </div>`;
        return;
    }
    if (d.status === 'error') {
        content.innerHTML = `<div class="discover-error">${esc(d.message || '搜索失败，请稍后再试')}</div>
          <div class="drawer-actions">
            <button type="button" class="btn primary" data-discover-retry>重新搜索</button>
            <button type="button" class="btn" data-drawer-close>关闭</button>
          </div>`;
        return;
    }
    const stations = d.stations || [];
    const picked = d.picked instanceof Set ? d.picked : new Set();
    const summaryTitle = stations.length
        ? `发现 ${stations.length} 个可选中转站`
        : '没有发现可衔接的中转站';
    const metaParts = [];
    if (d.message) metaParts.push(d.message);
    if (d.cached) metaParts.push('未重新请求 12306');
    if (d.requests) metaParts.push(`本次共发出 ${d.requests} 次请求`);
    const listHtml = stations.length
        ? `<div class="discover-list-hint">可多选多个中转站（点车站切换选中），选好后点「填入所选」，填入「中转」输入框后会自动查询</div>
          <div class="discover-stations">
            ${stations
                .map((station) => {
                    const code = String(station.code || '').toUpperCase();
                    const selected = picked.has(code);
                    return `<button type="button" class="discover-station ${selected ? 'selected' : ''}" data-discover-station="${esc(
                        station.code
                    )}">
                      <span class="ds-main"><span class="ds-name">${esc(station.name)}</span><span class="ds-code">${esc(
                          station.code
                      )}</span></span>
                      <span class="ds-meta">${station.city ? `${esc(station.city)} · ` : ''}<span class="ds-action">${selected ? '已选' : '选择'}</span></span>
                    </button>`;
                })
                .join('')}
          </div>`
        : `<div class="discover-empty">${esc(d.message || '换个日期或手动输入车站试试。')}</div>`;
    content.innerHTML = `<div class="discover-summary ${d.partial ? 'warn' : ''}">
        <div class="ds-title">${summaryTitle}${d.partial ? '（部分数据）' : ''}</div>
        <div class="ds-sub">${esc(metaParts.join(' · '))}</div>
      </div>
      ${listHtml}
      <div class="drawer-actions">
        <button type="button" class="btn" data-discover-retry>${d.partial ? '重试搜索' : '重新搜索'}</button>
        ${
            stations.length
                ? `<button type="button" class="btn primary" data-discover-apply ${picked.size ? '' : 'disabled'}>填入所选（${picked.size}）</button>`
                : ''
        }
        <button type="button" class="btn" data-drawer-close>关闭</button>
      </div>`;
}

function openDiscoverDrawer() {
    I.discover.drawerOpen = true;
    I.discover.picked = new Set((I.middles || []).map((m) => String(m.code || '').toUpperCase()));
    ensureDiscoverDrawer();
    renderDiscoverDrawer();
}

function toggleDiscoveredStation(code, btnEl) {
    const key = String(code || '').toUpperCase();
    if (!key) return;
    if (!(I.discover.picked instanceof Set)) I.discover.picked = new Set();
    if (I.discover.picked.has(key)) I.discover.picked.delete(key);
    else I.discover.picked.add(key);
    const selected = I.discover.picked.has(key);
    if (btnEl) {
        btnEl.classList.toggle('selected', selected);
        const action = btnEl.querySelector('.ds-action');
        if (action) action.textContent = selected ? '已选' : '选择';
    }
    updateDiscoverApplyButton();
}

function updateDiscoverApplyButton() {
    if (!discoverDrawerEl) return;
    const btn = discoverDrawerEl.querySelector('[data-discover-apply]');
    if (!btn) return;
    const count = I.discover.picked instanceof Set ? I.discover.picked.size : 0;
    btn.textContent = `填入所选（${count}）`;
    btn.disabled = count === 0;
}

function applyDiscoveredSelection() {
    const pickedCodes = I.discover.picked instanceof Set ? I.discover.picked : new Set();
    const stations = (I.discover.stations || [])
        .filter((station) => pickedCodes.has(String(station.code || '').toUpperCase()))
        .map((station) => ({ code: station.code, name: station.name }));
    if (!stations.length) {
        toast('请先在列表中选择中转站', 'warn');
        return;
    }
    if (!I.middlePicker) return;
    I.middlePicker.setValue(stations);
    closeDiscoverDrawer();
    toast(`已填入 ${stations.length} 个中转站：${stations.map((s) => s.name).join('、')}，正在查询…`, 'success', {
        timeout: 3000,
    });
    // 填入后直接按所选中转站查询，避免列表还停留在上一次的 0 条结果
    if (I.fromPicker?.getValue() && I.toPicker?.getValue() && I.dateInput?.value) {
        void runQuery({ recordHistory: true });
    }
}

function applyDiscoverSnapshot(job) {
    if (!job || job.jobId !== I.discover.jobId) return;
    I.discover.status = job.status === 'running' ? 'running' : job.status;
    I.discover.stage = job.stage || '';
    I.discover.doneCities = Number(job.doneCities) || 0;
    I.discover.totalCities = Number(job.totalCities) || 0;
    I.discover.requests = Number(job.requests) || 0;
    I.discover.stations = Array.isArray(job.stations) ? job.stations : [];
    I.discover.partial = Boolean(job.partial);
    I.discover.cached = Boolean(job.cached);
    I.discover.message = job.message || '';
}

function scheduleDiscoverPoll(delay = 700) {
    stopDiscoverPolling();
    I.discover.timer = setTimeout(async () => {
        I.discover.timer = null;
        const jobId = I.discover.jobId;
        if (!jobId || I.discover.status !== 'running') return;
        try {
            const job = await api(
                `/api/interline/discover-stations?jobId=${encodeURIComponent(jobId)}`
            );
            if (I.discover.jobId !== job.jobId) return;
            applyDiscoverSnapshot(job);
            renderDiscoverDrawer();
            if (I.discover.status === 'running') {
                scheduleDiscoverPoll(700);
                return;
            }
            if (!I.discover.drawerOpen && I.discover.status === 'done') {
                const count = (I.discover.stations || []).length;
                toast(
                    count
                        ? `已搜索到 ${count} 个中转站，点击「搜索更多中转站」查看`
                        : '搜索完成，没有发现更多可衔接的中转站',
                    count ? 'success' : 'warn',
                    { timeout: 4000 }
                );
            }
        } catch {
            if (I.discover.jobId === jobId && I.discover.status === 'running') {
                scheduleDiscoverPoll(1500);
            }
        }
    }, delay);
}

async function openDiscoverSearch(force = false) {
    if (!I.fromPicker || !I.toPicker || !I.dateInput) return;
    const from = I.fromPicker.getValue();
    const to = I.toPicker.getValue();
    const date = I.dateInput.value;
    if (!from || !to) {
        toast('请先选择出发站和到达站，再搜索更多中转站', 'error');
        return;
    }
    if (from.code === to.code) {
        toast('出发站和到达站不能相同', 'error');
        return;
    }
    if (!date || date < state.today) {
        toast('查询日期不能早于今天', 'error');
        return;
    }
    const strictFrom = Boolean(I.filters.strictFrom);
    const strictTo = Boolean(I.filters.strictTo);
    const sig = `${date}|${from.code}|${to.code}|${strictFrom ? '1' : '0'}|${strictTo ? '1' : '0'}`;
    const strictParts = [];
    if (strictFrom) strictParts.push('出发');
    if (strictTo) strictParts.push('到达');
    const strictSuffix = strictParts.length ? ` · 严格筛选：${strictParts.join('+')}` : '';
    const routeText = `${from.name} → ${to.name} · ${date}${strictSuffix}`;
    const d = I.discover;
    if (
        !force &&
        d.sig === sig &&
        d.jobId &&
        (d.status === 'running' || d.status === 'done' || d.status === 'error')
    ) {
        d.routeText = routeText;
        openDiscoverDrawer();
        if (d.status === 'running') scheduleDiscoverPoll(300);
        return;
    }
    stopDiscoverPolling();
    d.jobId = '';
    d.sig = sig;
    d.routeText = routeText;
    d.status = 'starting';
    d.stage = '正在创建搜索任务…';
    d.doneCities = 0;
    d.totalCities = 0;
    d.requests = 0;
    d.stations = [];
    d.partial = false;
    d.cached = false;
    d.message = '';
    d.startedAt = Date.now();
    d.drawerOpen = true;
    openDiscoverDrawer();
    try {
        const job = await api('/api/interline/discover-stations', {
            method: 'POST',
            body: { date, from: from.code, to: to.code, force, strictFrom, strictTo },
        });
        if (I.discover.sig !== sig) return;
        I.discover.jobId = job.jobId;
        applyDiscoverSnapshot(job);
        renderDiscoverDrawer();
        if (I.discover.status === 'running') scheduleDiscoverPoll(500);
    } catch (error) {
        if (I.discover.sig !== sig) return;
        I.discover.status = 'error';
        I.discover.message = error.message;
        I.discover.stage = '搜索失败';
        renderDiscoverDrawer();
    }
}

async function runQuery({ recordHistory = true } = {}) {
    I.from = I.fromPicker.getValue();
    I.to = I.toPicker.getValue();
    I.middles = I.middlePicker.getValue() || [];
    I.date = I.dateInput.value;
    if (!I.from || !I.to) {
        toast('请先选择出发站和到达站', 'error');
        return;
    }
    if (I.from.code === I.to.code) {
        toast('出发站和到达站不能相同', 'error');
        return;
    }
    if (!I.date || I.date < state.today) {
        toast('查询日期不能早于今天', 'error');
        return;
    }
    const seq = ++querySeq;
    I.loading = true;
    I.error = null;
    I.calendarActive = true;
    I.expanded.clear();
    renderTable();
    renderStatus();
    try {
        const middleCodes = I.middles.map((m) => m.code);
        const data = await api('/api/interline', {
            method: 'POST',
            body: {
                date: I.date,
                from: I.from.code,
                to: I.to.code,
                middleStation: middleCodes.length === 1 ? middleCodes[0] : '',
                middleStations: middleCodes,
                // 严格筛选交给服务端在按方案数截断之前过滤，避免限额被不符合条件的方案占掉
                strictFrom: Boolean(I.filters.strictFrom),
                strictTo: Boolean(I.filters.strictTo),
                strictMiddle: Boolean(I.filters.strictMiddle),
                showWZ: I.showWZ,
                // 勾选“只看有票”时仅查询官方有票方案；默认同时补齐候补/无票联程
                includeNoTicket: !I.filters.onlyAvailable,
                limitedNum: I.limitedNum,
            },
        });
        // 期间用户又切换了日期/重新查询，旧结果直接丢弃
        if (seq !== querySeq) return;
        I.results = data.plans || [];
        const metaMiddles = (Array.isArray(data.middles) ? data.middles : [])
            .map((m) => ({ code: m.code, name: m.name || m.code }))
            .filter((m) => m.code);
        const meta = {
            from: data.from,
            to: data.to,
            middle: data.middle,
            middles: metaMiddles.length ? metaMiddles : I.middles.map((m) => ({ code: m.code, name: m.name })),
            date: data.date,
        };
        I.meta = meta;
        if (I.filters.keywords.length) {
            const available = new Set();
            for (const plan of I.results) {
                if (plan.start_train_code) available.add(plan.start_train_code);
                for (const leg of plan.ticketList || []) {
                    if (leg.start_train_code) available.add(leg.start_train_code);
                }
                if (plan.middle_station_name) available.add(plan.middle_station_name);
            }
            I.filters.keywords = I.filters.keywords.filter((value) => available.has(value));
        }
        I.lastUpdated = Date.now();
        I.loading = false;
        if (recordHistory) {
            try {
                const h = await api('/api/history', {
                    method: 'POST',
                    body: {
                        type: 'interline',
                        from: { code: meta.from.code, name: meta.from.name },
                        to: { code: meta.to.code, name: meta.to.name },
                        middle: meta.middle
                            ? { code: meta.middle.code, name: meta.middle.name }
                            : meta.middles?.[0]
                              ? { code: meta.middles[0].code, name: meta.middles[0].name }
                              : null,
                        middles: (meta.middles || []).map((m) => ({ code: m.code, name: m.name })),
                        date: I.date,
                    },
                });
                if (seq === querySeq) state.history = h.history || state.history;
            } catch {
                // 忽略历史记录失败
            }
        }
        renderTable();
        renderStatus();
        void loadCalendar({ force: false });
    } catch (error) {
        if (seq !== querySeq) return;
        I.loading = false;
        I.results = null;
        I.meta = null;
        I.error = error.message;
        renderTable();
        renderStatus();
        void loadCalendar({ force: false });
    }
}

export function render(container, context) {
    stopDiscoverPolling();
    removeDiscoverDrawer();
    ctx = context;
    rootEl = container;
    const params = context.params?.requery;
    if (params) {
        if (params.from) I.from = params.from;
        if (params.to) I.to = params.to;
        const middleList =
            Array.isArray(params.middles) && params.middles.length
                ? params.middles
                : params.middle
                  ? [params.middle]
                  : [];
        I.middles = middleList
            .filter((m) => m && m.code)
            .map((m) => ({ code: m.code, name: m.name || m.code }));
        if (params.date) I.date = params.date;
    }
    if (!I.date || I.date < state.today) I.date = state.today;
    rootEl.innerHTML = '';

    const querybar = document.createElement('div');
    querybar.className = 'querybar';
    const qgroup = document.createElement('div');
    qgroup.className = 'qgroup';
    const fromField = createStationField({
        label: '出发',
        value: I.from,
        placeholder: '出发站',
        onChange: (v) => {
            I.from = v;
        },
    });
    const toField = createStationField({
        label: '到达',
        value: I.to,
        placeholder: '到达站',
        onChange: (v) => {
            I.to = v;
        },
    });
    I.fromPicker = fromField.picker;
    I.toPicker = toField.picker;
    qgroup.appendChild(fromField.field);
    const swapBtn = document.createElement('button');
    swapBtn.type = 'button';
    swapBtn.className = 'swap';
    swapBtn.title = '交换出发站和到达站';
    swapBtn.textContent = '⇄';
    qgroup.appendChild(swapBtn);
    qgroup.appendChild(toField.field);
    querybar.appendChild(qgroup);

    const middleGroup = document.createElement('div');
    middleGroup.className = 'middle-query-group';
    const middleField = createMultiStationField({
        label: '中转',
        value: I.middles,
        placeholder: '选填，可多选',
        onChange: (v) => {
            I.middles = v;
        },
    });
    middleField.picker.input.title =
        '选填，可多选：留空按 12306 官方推荐的中转站查询；选择多个中转站后分别查询各中转站并合并结果';
    I.middlePicker = middleField.picker;
    middleGroup.appendChild(middleField.field);
    const moreStationsBtn = document.createElement('button');
    moreStationsBtn.type = 'button';
    moreStationsBtn.className = 'btn more-stations-btn';
    moreStationsBtn.textContent = '搜索更多中转站';
    moreStationsBtn.title = '按当前路线和日期搜索更多中转站（会放慢速度避免触发风控）';
    middleGroup.appendChild(moreStationsBtn);
    querybar.appendChild(middleGroup);

    const dateField = document.createElement('div');
    dateField.className = 'qfield date-field';
    dateField.innerHTML = `<label>日期</label><input type="date">`;
    I.dateInput = dateField.querySelector('input');
    I.dateInput.min = state.today;
    I.dateInput.value = I.date;
    querybar.appendChild(dateField);

    const limitField = document.createElement('div');
    limitField.className = 'qfield';
    limitField.style.flex = '0 0 104px';
    limitField.innerHTML = `<label>方案</label><select><option value="10">10 条</option><option value="20">20 条</option><option value="30">30 条</option></select>`;
    const limitSelect = limitField.querySelector('select');
    limitSelect.value = String(I.limitedNum);
    limitSelect.addEventListener('change', () => {
        I.limitedNum = Number(limitSelect.value) || 10;
    });
    querybar.appendChild(limitField);

    const wzLabel = document.createElement('label');
    wzLabel.className = 'toglabel';
    wzLabel.innerHTML = `<input type="checkbox" ${I.showWZ ? 'checked' : ''}>显示无座`;
    wzLabel.querySelector('input').addEventListener('change', (e) => {
        I.showWZ = e.target.checked;
    });
    querybar.appendChild(wzLabel);

    const queryBtn = document.createElement('button');
    queryBtn.type = 'button';
    queryBtn.className = 'primary-btn';
    queryBtn.textContent = '查询中转';
    querybar.appendChild(queryBtn);

    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = 'btn';
    favBtn.textContent = '收藏路线';
    querybar.appendChild(favBtn);

    const myFavBtn = document.createElement('button');
    myFavBtn.type = 'button';
    myFavBtn.className = 'btn';
    myFavBtn.textContent = '我的收藏';
    myFavBtn.title = '从收藏的路线中一键填入出发/到达站';
    querybar.appendChild(myFavBtn);
    rootEl.appendChild(querybar);

    swapBtn.addEventListener('click', () => {
        const a = I.fromPicker.getValue();
        const b = I.toPicker.getValue();
        I.fromPicker.setValue(b, { silent: true });
        I.toPicker.setValue(a, { silent: true });
        I.from = b;
        I.to = a;
    });
    queryBtn.addEventListener('click', () => void runQuery({ recordHistory: true }));
    moreStationsBtn.addEventListener('click', () => void openDiscoverSearch(false));
    favBtn.addEventListener('click', async () => {
        const from = I.fromPicker.getValue();
        const to = I.toPicker.getValue();
        if (!from || !to) {
            toast('请先选择出发站和到达站', 'error');
            return;
        }
        try {
            const data = await api('/api/favorites/routes', { method: 'POST', body: { from, to } });
            state.favorites = data.favorites;
            toast(`已收藏路线 ${from.name} → ${to.name}`, 'success', { timeout: 2500 });
        } catch (error) {
            toast(error.message, 'error');
        }
    });
    myFavBtn.addEventListener('click', () => {
        openRouteFavoritesMenu(myFavBtn, (route) => {
            I.fromPicker.setValue(route.from);
            I.toPicker.setValue(route.to);
            I.from = route.from;
            I.to = route.to;
            if (I.middlePicker.getValue().length) {
                I.middlePicker.setValue([], { silent: true });
                I.middles = [];
            }
            I.date = I.dateInput.value || I.date;
            toast(`已填入收藏路线并查询：${route.from.name} → ${route.to.name}`, 'success', { timeout: 2500 });
            void runQuery({ recordHistory: true });
        });
    });

    const filterbar = document.createElement('div');
    filterbar.className = 'filterbar';
    filterbar.innerHTML = `
      <div class="fgroup">
        <span class="lbl">车次</span>
        <button type="button" class="tog" data-flag="">全部</button>
        ${FLAG_DEFS.map((f) => `<button type="button" class="tog" data-flag="${f.flag}">${esc(f.label)}</button>`).join('')}
      </div>
      <div class="fgroup">
        <span class="lbl">出发时段</span>
        ${TIME_SLOTS.map((s) => `<button type="button" class="tog" data-slot="${s.key}">${esc(s.label)}</button>`).join('')}
      </div>
      <div class="fgroup collapsible-filter">
        <button type="button" class="filter-toggle" data-toggle-filter="time" aria-expanded="false" title="点击展开/收起精确时段筛选（精确到 hh:mm，起止均包含边界；起始晚于结束按跨午夜处理）">
          <span class="lbl">精确时段</span>
          <span class="filter-summary" data-filter-summary>不限</span>
          <span class="filter-caret" aria-hidden="true">▾</span>
        </button>
        <div class="filter-body time-range-group" data-filter-body="time" hidden>
          <span class="time-range-label">出发</span>
          <input type="text" class="time-input" placeholder="--:--" maxlength="5" data-start-from aria-label="出发时间起" title="点击选择或输入 HH:mm">
          <span class="time-sep">–</span>
          <input type="text" class="time-input" placeholder="--:--" maxlength="5" data-start-to aria-label="出发时间止" title="点击选择或输入 HH:mm">
          <span class="time-range-label" style="margin-left:4px">到达</span>
          <input type="text" class="time-input" placeholder="--:--" maxlength="5" data-arrive-from aria-label="到达时间起" title="点击选择或输入 HH:mm">
          <span class="time-sep">–</span>
          <input type="text" class="time-input" placeholder="--:--" maxlength="5" data-arrive-to aria-label="到达时间止" title="点击选择或输入 HH:mm">
          <button type="button" class="tog" data-clear-time title="清空精确时段筛选">清除</button>
        </div>
      </div>
      <div class="fgroup collapsible-filter">
        <button type="button" class="filter-toggle" data-toggle-filter="duration" aria-expanded="false" title="点击展开/收起总历时筛选（格式 hh:mm 或小时数，起止均包含边界）">
          <span class="lbl">总历时</span>
          <span class="filter-summary" data-filter-summary>不限</span>
          <span class="filter-caret" aria-hidden="true">▾</span>
        </button>
        <div class="filter-body duration-range-group" data-filter-body="duration" hidden>
          <span class="time-range-label">最短</span>
          <input type="text" class="duration-input" placeholder="--:--" maxlength="6" data-duration-min aria-label="最短总历时" title="点击选择或输入最短总历时：支持 hh:mm（如 02:30）或小时数（如 2.5）">
          <span class="time-sep">–</span>
          <span class="time-range-label">最长</span>
          <input type="text" class="duration-input" placeholder="--:--" maxlength="6" data-duration-max aria-label="最长总历时" title="点击选择或输入最长总历时：支持 hh:mm（如 08:00）或小时数（如 8）">
          <button type="button" class="tog" data-clear-duration title="清空总历时筛选">清除</button>
        </div>
      </div>
      <label class="toglabel" title="只保留每一程都有余票的中转方案；默认不勾选时不按余票筛选"><input type="checkbox" data-only-available>只看有票</label>
      <div class="fgroup strict-group" title="严格匹配站点：只保留第一程出发站 / 最后一程到达站 / 换乘站与所选站点完全一致的中转方案，过滤同城附近车站；全部取消则不限制">
        <span class="lbl">严格筛选</span>
        <button type="button" class="tog" data-strict="from">出发</button>
        <button type="button" class="tog" data-strict="to">到达</button>
        <button type="button" class="tog" data-strict="middle" title="只保留换乘站与「中转」所填车站一致的方案（未填中转站时不生效）">中转</button>
      </div>
      <div class="multi-select keyword-multi" data-keyword-multi>
        <button type="button" class="ms-trigger keyword-trigger" data-keyword-trigger aria-haspopup="true" aria-expanded="false" title="从当前中转方案结果中选择车次或换乘站（可多选）">
          <span class="ms-value" data-keyword-value>车次 / 换乘站</span>
          <span class="ms-arrow">▾</span>
        </button>
        <div class="ms-menu keyword-menu" data-keyword-menu hidden>
          <div data-keyword-options><div class="ms-empty">查询后可从结果中选择车次或换乘站</div></div>
        </div>
      </div>
      <div class="sortbar">
        <span>排序</span>
        <select data-sort>
          <option value="startTime-asc">出发时间 早→晚</option>
          <option value="startTime-desc">出发时间 晚→早</option>
          <option value="arriveTime-asc">到达时间 早→晚</option>
          <option value="duration-asc">总历时 短→长</option>
          <option value="duration-desc">总历时 长→短</option>
          <option value="price-asc">价格 低→高</option>
          <option value="price-desc">价格 高→低</option>
        </select>
      </div>`;
    rootEl.appendChild(filterbar);
    I.els.filterbar = filterbar;

    filterbar.addEventListener('click', (e) => {
        const toggleBtn = e.target.closest('[data-toggle-filter]');
        if (toggleBtn) {
            const key = toggleBtn.dataset.toggleFilter;
            if (key in I.expandedPanels) {
                I.expandedPanels[key] = !I.expandedPanels[key];
                syncCollapsibleFilters(filterbar);
            }
            return;
        }
        const flagBtn = e.target.closest('[data-flag]');
        if (flagBtn) {
            const flag = flagBtn.dataset.flag;
            if (flag === '') I.filters.flags = [];
            else if (I.filters.flags.includes(flag)) I.filters.flags = I.filters.flags.filter((x) => x !== flag);
            else I.filters.flags = [...I.filters.flags, flag];
            updateFilterControls();
            renderTable();
            renderStatus();
            return;
        }
        const slotBtn = e.target.closest('[data-slot]');
        if (slotBtn) {
            I.filters.timeSlot = slotBtn.dataset.slot;
            updateFilterControls();
            renderTable();
            renderStatus();
            return;
        }
        const strictBtn = e.target.closest('[data-strict]');
        if (strictBtn) {
            const key = strictFilterKey(strictBtn.dataset.strict);
            I.filters[key] = !I.filters[key];
            updateFilterControls();
            // 严格筛选参与服务端查询（在截断方案数之前过滤），切换后需要重新查询
            if (I.results !== null && !I.loading) {
                void runQuery({ recordHistory: false });
            } else {
                renderTable();
                renderStatus();
                void loadCalendar();
            }
            return;
        }
        const clearTimeBtn = e.target.closest('[data-clear-time]');
        if (clearTimeBtn) {
            I.filters.startFrom = '';
            I.filters.startTo = '';
            I.filters.arriveFrom = '';
            I.filters.arriveTo = '';
            updateFilterControls();
            renderTable();
            renderStatus();
            return;
        }
        const clearDurationBtn = e.target.closest('[data-clear-duration]');
        if (clearDurationBtn) {
            I.filters.durationMin = '';
            I.filters.durationMax = '';
            updateFilterControls();
            renderTable();
            renderStatus();
        }
    });
    filterbar.querySelector('[data-only-available]').addEventListener('change', (e) => {
        I.filters.onlyAvailable = e.target.checked;
        if (I.results !== null && !I.loading) {
            void runQuery({ recordHistory: false });
        } else {
            renderTable();
            renderStatus();
        }
    });
    const timeBindings = [
        ['[data-start-from]', 'startFrom'],
        ['[data-start-to]', 'startTo'],
        ['[data-arrive-from]', 'arriveFrom'],
        ['[data-arrive-to]', 'arriveTo'],
    ];
    for (const [selector, key] of timeBindings) {
        filterbar.querySelector(selector).addEventListener('change', (e) => {
            I.filters[key] = e.target.value || '';
            syncCollapsibleFilters(filterbar);
            renderTable();
            renderStatus();
        });
    }
    const durationInputs = [
        ['[data-duration-min]', 'durationMin'],
        ['[data-duration-max]', 'durationMax'],
    ];
    for (const [selector, key] of durationInputs) {
        const input = filterbar.querySelector(selector);
        input.addEventListener('change', (e) => {
            const normalized = normalizeDurationText(e.target.value);
            e.target.value = normalized;
            I.filters[key] = normalized;
            updateFilterControls();
            renderTable();
            renderStatus();
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                e.target.blur();
            }
        });
    }
    const keywordMulti = filterbar.querySelector('[data-keyword-multi]');
    const keywordTrigger = keywordMulti.querySelector('[data-keyword-trigger]');
    const keywordMenu = keywordMulti.querySelector('[data-keyword-menu]');
    const onKeywordDocDown = (event) => {
        if (!keywordMulti.contains(event.target)) closeKeywordMenu();
    };
    const onKeywordKeyDown = (event) => {
        if (event.key === 'Escape') {
            closeKeywordMenu();
            keywordTrigger.focus();
        }
    };
    function closeKeywordMenu() {
        if (keywordMenu.hidden) return;
        keywordMenu.hidden = true;
        keywordTrigger.setAttribute('aria-expanded', 'false');
        document.removeEventListener('mousedown', onKeywordDocDown, true);
        document.removeEventListener('keydown', onKeywordKeyDown);
    }
    function openKeywordMenu() {
        keywordMenu.hidden = false;
        keywordTrigger.setAttribute('aria-expanded', 'true');
        document.addEventListener('mousedown', onKeywordDocDown, true);
        document.addEventListener('keydown', onKeywordKeyDown);
    }
    keywordTrigger.addEventListener('click', () => {
        if (keywordMenu.hidden) openKeywordMenu();
        else closeKeywordMenu();
    });
    keywordMulti.querySelector('[data-keyword-options]').addEventListener('change', (event) => {
        if (!event.target.matches('[data-keyword-option]')) return;
        I.filters.keywords = Array.from(keywordMulti.querySelectorAll('[data-keyword-option]:checked')).map((x) => x.value);
        updateKeywordTrigger();
        renderTable();
        renderStatus();
    });
    filterbar.querySelector('[data-sort]').addEventListener('change', (e) => {
        I.filters.sort = e.target.value;
        renderTable();
        renderStatus();
    });
    enhanceTimeInputs(filterbar);

    const calendar = document.createElement('div');
    rootEl.appendChild(calendar);
    I.els.calendar = calendar;
    calendar.addEventListener('click', (e) => {
        const dayEl = e.target.closest('.day');
        if (!dayEl) return;
        const date = dayEl.dataset.date;
        if (!date || date === I.date) return;
        // 加载中也可以直接点日期切换，不用回到顶部输入框改
        I.date = date;
        if (I.dateInput) I.dateInput.value = date;
        void runQuery({ recordHistory: true });
    });

    const tableWrap = document.createElement('div');
    tableWrap.className = 'tablebox';
    rootEl.appendChild(tableWrap);
    I.els.table = tableWrap;
    tableWrap.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        const stEl = e.target.closest('[data-station-timetable]');
        if (stEl) {
            e.preventDefault();
            e.stopPropagation();
            void openStationTimetable(stEl.dataset.stationTimetable, stEl.dataset.stationCode, stEl.dataset.stationDate);
            return;
        }
        const ttEl = e.target.closest('[data-timetable-code]');
        if (ttEl) {
            ctx?.navigate('timetable', {
                requery: {
                    mode: 'train',
                    trainCode: ttEl.dataset.timetableCode,
                    date: ttEl.dataset.timetableDate || I.date,
                },
            });
            return;
        }
        const btn = e.target.closest('[data-action="toggle"]');
        const tr = e.target.closest('tr.data-row');
        const key = btn?.dataset.key || tr?.dataset.key;
        if (!key) return;
        if (I.expanded.has(key)) I.expanded.delete(key);
        else I.expanded.add(key);
        renderTable();
    });

    const status = document.createElement('div');
    status.className = 'statusbar';
    rootEl.appendChild(status);
    I.els.status = status;
    status.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        if (!['export-csv', 'export-json'].includes(action)) return;
        if (!I.results || !I.meta) {
            toast('暂无可导出的中转结果', 'warn');
            return;
        }
        const result = exportInterline(getFilteredPlans(), I.meta, action === 'export-csv' ? 'csv' : 'json');
        await downloadExportFile(result);
    });

    updateFilterControls();
    renderCalendar();
    renderTable();
    renderStatus();
    if (I.calendarActive && I.from && I.to && !params) void loadCalendar({ force: false });
    if (params) {
        void runQuery({ recordHistory: true });
    }
}

// 主题/排版设置变化时更新表格密度
on('settings-changed', () => {
    if (rootEl && I.results) renderTable();
});
