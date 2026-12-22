import { api } from '../api.js';
import { emit, on, saveSettings, state } from '../state.js';
import { createStationField } from '../station-picker.js';
import { enhanceTimeInputs } from '../time-picker.js';
import { openRouteFavoritesMenu } from '../route-favorites.js';
import {
    addDaysStr,
    buildBuyUrl,
    dayLabel,
    downloadExportFile,
    esc,
    exportTickets,
    fmtTime,
    getSeatColumns,
    matchesClockRange,
    matchesDurationRange,
    money,
    normalizeDurationText,
    playBeep,
    priceMapOf,
    saleHintHtml,
    saveTextFile,
    seatInfo,
    shortDateCN,
    toast,
} from '../ui.js';
import { openMonitorModal } from './monitor.js';

let ctx = null;
let rootEl = null;

const S = {
    from: null,
    to: null,
    date: '',
    results: null,
    meta: null,
    loading: false,
    error: null,
    lastUpdated: 0,
    autoQuerying: false,
    expandedKey: null,
    stopsCache: new Map(),
    stopsLoading: new Set(),
    stopsErrors: new Map(),
    hits: new Set(),
    filters: {
        flags: [],
        timeSlot: 'all',
        startFrom: '',
        startTo: '',
        arriveFrom: '',
        arriveTo: '',
        durationMin: '',
        durationMax: '',
        strictFrom: true,
        strictTo: true,
        onlyAvailable: false,
        seats: [],
        keywords: [],
        sort: 'startTime-asc',
    },
    expandedPanels: { time: false, duration: false },
    calendar: { signature: '', loading: false, days: [], meta: null, error: null },
    calendarActive: false,
    autoEnabled: true,
    countdown: 30,
    timer: null,
    querySeq: 0,
    fromPicker: null,
    toPicker: null,
    dateInput: null,
    keywordTimer: null,
    els: {},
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

const SEAT_FILTER_OPTIONS = [
    { value: '二等座', label: '有二等座', short: '二等座' },
    { value: '一等座', label: '有一等座', short: '一等座' },
    { value: '商务座', label: '有商务座', short: '商务座' },
    { value: '卧铺', label: '有卧铺', short: '卧铺' },
    { value: '硬座/软座', label: '有硬座 / 软座', short: '硬座/软座' },
    { value: '无座', label: '有无座', short: '无座' },
];

function seatFilterDisplay(seats) {
    if (!seats || !seats.length) return '席别不限';
    const labels = SEAT_FILTER_OPTIONS.filter((o) => seats.includes(o.value)).map((o) => o.short);
    if (labels.length <= 2) return labels.join(' + ');
    return `${labels[0]} 等 ${labels.length} 项`;
}

function keywordFilterDisplay(values) {
    if (!values || !values.length) return '车次 / 标签';
    if (values.length <= 2) return values.join(' + ');
    return `${values[0]} 等 ${values.length} 项`;
}

const SLEEPER_NAMES = ['软卧', '硬卧', '动卧', '高级软卧', '高级动卧', '一等卧', '二等卧'];

function computeFlags(trainCode, tags) {
    const code = String(trainCode || '').toUpperCase();
    const set = new Set();
    const first = code.charAt(0);
    if (TRAIN_LETTER_FLAGS.includes(first)) set.add(first);
    else set.add('O');
    if (tags.includes('复兴号')) set.add('F');
    if (tags.includes('智能动车组')) set.add('I');
    return set;
}

function matchesSingleSeatFilter(ticket, seatFilter) {
    const prices = ticket.prices || [];
    if (seatFilter === '卧铺') {
        return prices.some((p) => SLEEPER_NAMES.includes(p.seat_name) && seatInfo(p.num).available);
    }
    if (seatFilter === '硬座/软座') {
        return prices.some((p) => ['硬座', '软座'].includes(p.seat_name) && seatInfo(p.num).available);
    }
    return prices.some((p) => p.seat_name === seatFilter && seatInfo(p.num).available);
}

function matchesSeatFilter(ticket, seats) {
    if (!seats || !seats.length) return true;
    return seats.some((seatFilter) => matchesSingleSeatFilter(ticket, seatFilter));
}

function isSameStation(ticketName, ticketCode, stationRef) {
    if (!stationRef) return true;
    const codeA = String(ticketCode || '').toUpperCase();
    const codeB = String(stationRef.code || '').toUpperCase();
    if (codeA && codeB && codeA === codeB) return true;
    const normalize = (name) => String(name || '').replace(/\s+/g, '');
    return normalize(ticketName) === normalize(stationRef.name);
}

function lowestPrice(ticket) {
    const prices = (ticket.prices || []).filter((p) => Number(p.price) > 0);
    const available = prices.filter((p) => seatInfo(p.num).available);
    const pool = available.length ? available : prices;
    if (!pool.length) return Number.MAX_SAFE_INTEGER;
    return Math.min(...pool.map((p) => Number(p.price)));
}

function getFilteredTickets() {
    if (!S.results) return [];
    const f = S.filters;
    const slot = TIME_SLOTS.find((s) => s.key === f.timeSlot) || TIME_SLOTS[0];
    let list = S.results.filter((ticket) => {
        const tags = ticket.dw_flag || [];
        if (f.flags.length) {
            const flags = computeFlags(ticket.start_train_code, tags);
            if (!f.flags.some((flag) => flags.has(flag))) return false;
        }
        const hour = parseInt(String(ticket.start_time || '00:00').split(':')[0], 10) || 0;
        if (hour < slot.from || hour >= slot.to) return false;
        if (!matchesClockRange(ticket.start_time, f.startFrom, f.startTo)) return false;
        if (!matchesClockRange(ticket.arrive_time, f.arriveFrom, f.arriveTo)) return false;
        if (!matchesDurationRange(ticket.lishi, f.durationMin, f.durationMax)) return false;
        if (S.meta) {
            if (f.strictFrom && !isSameStation(ticket.from_station, ticket.from_station_telecode, S.meta.from)) {
                return false;
            }
            if (f.strictTo && !isSameStation(ticket.to_station, ticket.to_station_telecode, S.meta.to)) {
                return false;
            }
        }
        if (f.onlyAvailable && !(ticket.prices || []).some((p) => seatInfo(p.num).available)) return false;
        if (!matchesSeatFilter(ticket, f.seats)) return false;
        if (f.keywords.length) {
            const matchesKeyword = f.keywords.some(
                (value) => ticket.start_train_code === value || tags.includes(value)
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
            cmp = lowestPrice(a) - lowestPrice(b);
        }
        if (cmp === 0) cmp = a.start_time.localeCompare(b.start_time);
        return cmp * dir;
    });
    return list;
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

function clearTimer() {
    if (S.timer) {
        clearInterval(S.timer);
        S.timer = null;
    }
}

function scheduleTimer() {
    clearTimer();
    if (!S.results || !S.autoEnabled) return;
    S.countdown = Math.max(1, Number(state.settings.refreshIntervalSec) || 30);
    S.timer = setInterval(() => {
        if (!S.results) {
            clearTimer();
            return;
        }
        if (S.loading) return;
        S.countdown -= 1;
        if (S.countdown <= 0) {
            S.countdown = Math.max(1, Number(state.settings.refreshIntervalSec) || 30);
            void runQuery({ recordHistory: false, auto: true });
            return;
        }
        renderStatus();
    }, 1000);
    renderStatus();
}

function stayText(arrive, start) {
    if (!arrive || !start || arrive === '----' || start === '----') return '';
    const [ah, am] = arrive.split(':').map(Number);
    const [sh, sm] = start.split(':').map(Number);
    if ([ah, am, sh, sm].some((n) => Number.isNaN(n))) return '';
    let diff = sh * 60 + sm - (ah * 60 + am);
    if (diff < 0) diff += 24 * 60;
    if (diff === 0) return '始发 / 终到';
    return `停 ${diff} 分`;
}

function tagClass(tag) {
    if (tag === '复兴号' || tag === '动卧') return 'gold';
    if (tag === '静音车厢' || tag === '支持选铺') return 'green';
    return '';
}

function stopStayText(stop, index, total) {
    if (index === 0) return '始发';
    if (index === total - 1) return '终到';
    return stayText(stop.arrive_time, stop.start_time);
}

function renderCalendar() {
    const box = S.els.calendar;
    if (!box) return;
    if (!S.calendarActive || !S.from || !S.to) {
        box.innerHTML = '';
        return;
    }
    const range = calendarRange(S.date);
    const sig = `${S.from.code}|${S.to.code}|${range.start}|${range.end}`;
    const activeSig = S.calendar.signature === sig;
    const days = activeSig ? S.calendar.days : [];
    const loading = S.calendar.loading || !activeSig;
    if (S.calendar.error && activeSig && !loading) {
        box.innerHTML = `<div class="infobar warn"><span class="ico">!</span><div class="grow">7 日价格条加载失败：${esc(S.calendar.error)}</div></div>`;
        return;
    }
    const byDate = new Map(days.map((d) => [d.date, d]));
    const dates = [];
    let cursor = range.start;
    while (cursor <= range.end) {
        dates.push(cursor);
        cursor = addDaysStr(cursor, 1);
    }
    box.innerHTML = `<div class="daystrip">${dates
        .map((date) => {
            const day = byDate.get(date);
            let price = '--';
            let statusText = '查询中…';
            let statusClass = '';
            if (!loading && day) {
                price = day.price ? money(day.price) : '--';
                statusText = day.statusText || '';
                if (day.status === 'available') statusClass = '';
                else if (day.status === 'waitlist') statusClass = 'hou';
                else if (day.status === 'presale') statusClass = 'pre';
                else if (day.status === 'error') statusClass = 'err';
                else statusClass = 'none';
            }
            return `<div class="day ${date === S.date ? 'active' : ''} ${loading ? 'loading' : ''}" data-date="${date}" title="${esc(day?.error || day?.statusText || '')}">
                <small>${shortDateCN(date)} ${esc(dayLabel(date, state.today))}</small>
                <strong>${esc(price)}</strong>
                <span class="${statusClass}">${esc(statusText)}</span>
            </div>`;
        })
        .join('')}</div>`;
}

async function loadCalendar({ force = false } = {}) {
    if (!S.calendarActive || !S.from || !S.to) return;
    const range = calendarRange(S.date);
    const sig = `${S.from.code}|${S.to.code}|${range.start}|${range.end}`;
    if (!force && S.calendar.signature === sig) {
        if (S.calendar.days.length || S.calendar.loading) {
            renderCalendar();
            return;
        }
    }
    S.calendar = { signature: sig, loading: true, days: [], meta: null, error: null };
    renderCalendar();
    try {
        const data = await api('/api/price-calendar', {
            method: 'POST',
            body: {
                from: S.from.code,
                to: S.to.code,
                startDate: range.start,
                endDate: range.end,
            },
        });
        if (S.calendar.signature !== sig) return;
        S.calendar = { signature: sig, loading: false, days: data.days || [], meta: data, error: null };
        renderCalendar();
    } catch (error) {
        if (S.calendar.signature !== sig) return;
        S.calendar = { signature: sig, loading: false, days: [], meta: null, error: error.message };
        renderCalendar();
    }
}

function detailHtml(ticket, span) {
    const key = `${ticket.start_train_code}|${S.date}`;
    const loading = S.stopsLoading.has(key);
    const error = S.stopsErrors.get(key);
    const data = S.stopsCache.get(key);
    let inner = '';
    if (loading) {
        inner = `<div class="detail-panel"><span class="spinner"></span> 正在获取 ${esc(ticket.start_train_code)} 经停站信息…</div>`;
    } else if (error) {
        inner = `<div class="detail-panel" style="color:var(--red)">获取经停站失败：${esc(error)}</div>`;
    } else if (data && data.stations) {
        const stations = data.stations;
        const first = stations[0] || {};
        const last = stations[stations.length - 1] || {};
        const metaPills = [
            first.train_class_name ? `<span class="meta-pill">${esc(first.train_class_name)}</span>` : '',
            first.service_type !== undefined
                ? `<span class="meta-pill">${first.service_type === '0' ? '无空调' : '有空调'}</span>`
                : '',
            first.end_station_name ? `<span class="meta-pill">终到 ${esc(first.end_station_name)}</span>` : '',
            `<span class="meta-pill">${stations.length} 站</span>`,
        ]
            .filter(Boolean)
            .join('');
        inner = `<div class="detail-panel">
            <div class="stop-header">
                <span class="code link" data-action="timetable" data-code="${esc(data.trainCode || ticket.start_train_code)}" title="在时刻表查看 ${esc(data.trainCode || ticket.start_train_code)}">${esc(data.trainCode || ticket.start_train_code)}</span>
                <div class="meta-pills">${metaPills}</div>
                <span style="color:var(--muted)">${esc(data.fromStation || '')} → ${esc(data.toStation || '')}</span>
            </div>
            <div class="stops">
                ${stations
                    .map((stop, index) => {
                        const startT = index === 0 ? stop.start_time : stop.arrive_time;
                        const endT = index === stations.length - 1 ? stop.arrive_time : stop.start_time;
                        const timeLine =
                            index === 0
                                ? `${stop.start_time} 发`
                                : index === stations.length - 1
                                  ? `${stop.arrive_time} 到`
                                  : `${stop.arrive_time} / ${stop.start_time}`;
                        return `<div class="stop"><div class="n"><span class="station-link" data-action="station-timetable" data-station-name="${esc(stop.station_name)}" title="在时刻表查看 ${esc(stop.station_name)} 站时刻表">${esc(stop.station_name)}</span></div><div class="t">${esc(timeLine)}</div><div class="stay">${esc(stopStayText(stop, index, stations.length))}</div></div>`;
                    })
                    .join('')}
            </div>
        </div>`;
    } else {
        inner = `<div class="detail-panel">点击该行查看该车次沿途停靠站。</div>`;
    }
    return `<tr class="detail-row"><td colspan="${span}">${inner}</td></tr>`;
}

function renderTable() {
    const box = S.els.table;
    if (!box) return;
    renderKeywordOptions();
    const boxWrap = box;
    if (S.error) {
        boxWrap.innerHTML = `<div class="error-box">${esc(S.error)}</div>`;
        return;
    }
    if (!S.results && S.loading) {
        boxWrap.innerHTML = `<div class="empty"><span class="spinner"></span> 正在查询 12306 余票…</div>`;
        return;
    }
    if (!S.results) {
        boxWrap.innerHTML = `<div class="empty"><div class="big">输入出发站、到达站和日期开始查票</div>支持中文、拼音、三字码搜索车站；查询结果会显示各席别余票与票价。</div>`;
        return;
    }
    const filtered = getFilteredTickets();
    S.filtered = filtered;
    if (!S.results.length) {
        boxWrap.innerHTML = `<div class="empty"><div class="big">没有查询到相关车次信息</div>换个日期或检查出发站、到达站后重试。</div>`;
        return;
    }
    const seatCols = getSeatColumns(filtered);
    const totalCols = 6 + seatCols.length + 2;
    const rows = filtered
        .map((ticket) => {
            const key = `${ticket.start_train_code}|${S.date}`;
            const expanded = S.expandedKey === key;
            const seatMap = priceMapOf(ticket);
            const buyUrl = buildBuyUrl(
                S.meta.from.name,
                S.meta.from.code,
                S.meta.to.name,
                S.meta.to.code,
                S.date,
                ticket.start_train_code
            );
            const sameDay = ticket.arrive_date === ticket.start_date;
            const dayTag = sameDay
                ? '当日达'
                : ticket.arrive_date === addDaysStr(ticket.start_date, 1)
                  ? '次日达'
                  : `${shortDateCN(ticket.arrive_date)} 到`;
            const seatCells = seatCols
                .map((seatName) => {
                    const p = seatMap.get(seatName);
                    if (!p) return `<td><span class="st dash">—</span></td>`;
                    const info = seatInfo(p.num);
                    return `<td><div class="seat"><span class="price">${money(p.price)}</span><span class="st ${info.kind}" title="${esc(seatName)} ${esc(info.full)}">${esc(info.short)}</span></div></td>`;
                })
                .join('');
            const tags = (ticket.dw_flag || [])
                .map((tag) => `<span class="tg ${tagClass(tag)}">${esc(tag)}</span>`)
                .join('');
            const hit = S.hits.has(ticket.start_train_code) ? 'hit-row' : '';
            const fromName = ticket.from_station || S.meta.from.name;
            const toName = ticket.to_station || S.meta.to.name;
            const row = `<tr class="data-row ${expanded ? 'selected' : ''} ${hit}" data-code="${esc(ticket.start_train_code)}">
                <td><span class="code link" data-action="timetable" data-code="${esc(ticket.start_train_code)}" title="在时刻表查看 ${esc(ticket.start_train_code)}">${esc(ticket.start_train_code)}</span>${saleHintHtml(ticket)}</td>
                <td class="station"><span class="station-link" data-action="station-timetable" data-station-name="${esc(fromName)}" data-station-code="${esc(ticket.from_station_telecode || '')}" title="在时刻表查看 ${esc(fromName)} 站时刻表">${esc(fromName)}</span></td>
                <td class="time">${esc(ticket.start_time)}</td>
                <td class="station"><span class="station-link" data-action="station-timetable" data-station-name="${esc(toName)}" data-station-code="${esc(ticket.to_station_telecode || '')}" title="在时刻表查看 ${esc(toName)} 站时刻表">${esc(toName)}</span></td>
                <td class="time">${esc(ticket.arrive_time)}${sameDay ? '' : '<small style="color:var(--muted);font-weight:400"> +' + (Math.round((new Date(ticket.arrive_date + 'T00:00:00Z') - new Date(ticket.start_date + 'T00:00:00Z')) / 86400000)) + '</small>'}</td>
                <td class="dur">${esc(ticket.lishi)}<small>${esc(dayTag)}</small></td>
                ${seatCells}
                <td><div class="tags">${tags || '<span class="tg gray">/</span>'}</div></td>
                <td class="ops">
                  <button data-action="monitor" data-code="${esc(ticket.start_train_code)}">监控</button>
                  <button data-action="fav-train" data-code="${esc(ticket.start_train_code)}">收藏</button>
                  <a href="${esc(buyUrl)}" target="_blank" rel="noopener noreferrer">12306</a>
                </td>
            </tr>`;
            return expanded ? row + detailHtml(ticket, totalCols) : row;
        })
        .join('');
    const seatHeaders = seatCols.map((s) => `<th>${esc(s)}</th>`).join('');
    const density = state.settings.density === 'comfortable' ? 'comfortable' : 'dense';
    const strictParts = [];
    if (S.filters.strictFrom) strictParts.push('出发');
    if (S.filters.strictTo) strictParts.push('到达');
    const emptyHint = strictParts.length
        ? `当前筛选条件下没有车次；若启用了严格筛选（${strictParts.join(' + ')}），可尝试关闭它来包含附近车站，或放宽其他筛选条件`
        : '当前筛选条件下没有车次，试试放宽筛选条件';
    boxWrap.innerHTML = `<table class="grid ${density}">
        <thead><tr>
          <th>车次</th><th>出发站</th><th>发时</th><th>到达站</th><th>到时</th><th>历时</th>
          ${seatHeaders}
          <th>特色</th><th>操作</th>
        </tr></thead>
        <tbody>${rows || `<tr><td colspan="${totalCols + 1}"><div class="empty">${esc(emptyHint)}</div></td></tr>`}</tbody>
    </table>`;
}

function renderStatus() {
    const el = S.els.status;
    if (!el) return;
    const total = S.results ? S.results.length : 0;
    const filtered = getFilteredTickets();
    S.filtered = filtered;
    const updateText = S.loading
        ? '正在刷新…'
        : S.lastUpdated
          ? `数据更新于 ${fmtTime(S.lastUpdated)}`
          : '尚未查询';
    const refreshText = S.results
        ? S.autoEnabled
            ? ` · ${S.countdown} 秒后自动刷新`
            : ' · 自动刷新已暂停'
        : '';
    el.innerHTML = `
      <span><i class="dot ${S.autoEnabled && S.results ? '' : 'paused'}"></i>${esc(updateText)}${esc(refreshText)}</span>
      <span>共 <span class="count">${total}</span> 趟，已筛出 <span class="count">${filtered.length}</span> 趟</span>
      <div class="right">
        ${S.results ? `<button class="btn link" data-action="pause">${S.autoEnabled ? '暂停自动刷新' : '恢复自动刷新'}</button>` : ''}
        <span>导出：<button class="btn link" data-action="export-csv">CSV</button> / <button class="btn link" data-action="export-json">JSON</button></span>
      </div>`;
}

function keywordOptionsFromResults() {
    const trains = [];
    const tags = [];
    const seenTrains = new Set();
    const seenTags = new Set();
    for (const ticket of S.results || []) {
        const code = ticket.start_train_code;
        if (code && !seenTrains.has(code)) {
            seenTrains.add(code);
            trains.push(code);
        }
        for (const tag of ticket.dw_flag || []) {
            if (tag && !seenTags.has(tag)) {
                seenTags.add(tag);
                tags.push(tag);
            }
        }
    }
    return { trains, tags };
}

function updateKeywordTrigger() {
    const multi = S.els.filterbar?.querySelector('[data-keyword-multi]');
    if (!multi) return;
    const values = S.filters.keywords || [];
    const valueEl = multi.querySelector('[data-keyword-value]');
    const trigger = multi.querySelector('[data-keyword-trigger]');
    if (valueEl) valueEl.textContent = keywordFilterDisplay(values);
    if (trigger) {
        trigger.classList.toggle('active', values.length > 0);
        trigger.title = values.length
            ? `已选：${values.join('、')}（点击修改）`
            : '从当前查询结果中选择车次或标签（可多选）';
    }
}

function renderKeywordOptions() {
    const multi = S.els.filterbar?.querySelector('[data-keyword-multi]');
    if (!multi) return;
    const box = multi.querySelector('[data-keyword-options]');
    if (!box) return;
    if (multi.dataset.optionsSignature !== keywordSignature()) {
        const { trains, tags } = keywordOptionsFromResults();
        const selected = new Set(S.filters.keywords || []);
        if (!trains.length && !tags.length) {
            box.innerHTML = `<div class="ms-empty">${S.results ? '当前查询结果为空，没有可选车次或标签' : '查询后可从结果中选择车次或标签'}</div>`;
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
                tags.length
                    ? `<div class="ms-group-title">标签（${tags.length}）</div><div class="kw-grid">${renderOptions(tags)}</div>`
                    : ''
            }`;
        }
        multi.dataset.optionsSignature = keywordSignature();
    }
    // 选中状态可能被外部参数（如收藏车次重查）改变，每次都同步勾选与高亮
    const selected = new Set(S.filters.keywords || []);
    box.querySelectorAll('[data-keyword-option]').forEach((checkbox) => {
        checkbox.checked = selected.has(checkbox.value);
        checkbox.closest('.ms-option')?.classList.toggle('checked', checkbox.checked);
    });
    updateKeywordTrigger();
}

function keywordSignature() {
    const { trains, tags } = keywordOptionsFromResults();
    return `${trains.join('|')}##${tags.join('|')}`;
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
        time: timeFilterSummary(S.filters),
        duration: durationFilterSummary(S.filters),
    };
    for (const key of ['time', 'duration']) {
        const toggle = box.querySelector(`[data-toggle-filter="${key}"]`);
        const body = box.querySelector(`[data-filter-body="${key}"]`);
        if (!toggle) continue;
        const expanded = Boolean(S.expandedPanels[key]);
        toggle.setAttribute('aria-expanded', String(expanded));
        if (body) body.hidden = !expanded;
        const summaryEl = toggle.querySelector('[data-filter-summary]');
        const summary = summaries[key];
        if (summaryEl) summaryEl.textContent = summary;
        toggle.classList.toggle('has-value', summary !== '不限');
    }
}

function updateFilterControls() {
    const box = S.els.filterbar;
    if (!box) return;
    box.querySelectorAll('[data-flag]').forEach((btn) => {
        const flag = btn.dataset.flag;
        btn.classList.toggle('on', flag === '' ? S.filters.flags.length === 0 : S.filters.flags.includes(flag));
    });
    box.querySelectorAll('[data-slot]').forEach((btn) => {
        btn.classList.toggle('on', btn.dataset.slot === S.filters.timeSlot);
    });
    const cb = box.querySelector('[data-only-available]');
    if (cb) cb.checked = S.filters.onlyAvailable;
    box.querySelectorAll('[data-strict]').forEach((btn) => {
        const key = btn.dataset.strict === 'from' ? 'strictFrom' : 'strictTo';
        btn.classList.toggle('on', Boolean(S.filters[key]));
    });
    const seatMulti = box.querySelector('[data-seat-multi]');
    if (seatMulti) {
        const seats = S.filters.seats || [];
        const valueEl = seatMulti.querySelector('[data-seat-value]');
        const trigger = seatMulti.querySelector('[data-seat-trigger]');
        const allBox = seatMulti.querySelector('[data-seat-all]');
        if (valueEl) valueEl.textContent = seatFilterDisplay(seats);
        if (trigger) {
            trigger.classList.toggle('active', seats.length > 0);
            trigger.title = seats.length
                ? `已选：${SEAT_FILTER_OPTIONS.filter((o) => seats.includes(o.value))
                      .map((o) => o.label)
                      .join('、')}（点击修改）`
                : '按席别筛选（可多选）';
        }
        if (allBox) {
            allBox.checked = seats.length === 0;
            allBox.closest('.ms-option')?.classList.toggle('checked', allBox.checked);
        }
        seatMulti.querySelectorAll('[data-seat-option]').forEach((optionBox) => {
            optionBox.checked = seats.includes(optionBox.value);
            optionBox.closest('.ms-option')?.classList.toggle('checked', optionBox.checked);
        });
    }
    updateKeywordTrigger();
    const sortSel = box.querySelector('[data-sort]');
    if (sortSel) sortSel.value = S.filters.sort;
    const timeBindings = [
        ['[data-start-from]', 'startFrom'],
        ['[data-start-to]', 'startTo'],
        ['[data-arrive-from]', 'arriveFrom'],
        ['[data-arrive-to]', 'arriveTo'],
    ];
    for (const [selector, key] of timeBindings) {
        const input = box.querySelector(selector);
        if (input && document.activeElement !== input) input.value = S.filters[key] || '';
    }
    const durationBindings = [
        ['[data-duration-min]', 'durationMin'],
        ['[data-duration-max]', 'durationMax'],
    ];
    for (const [selector, key] of durationBindings) {
        const input = box.querySelector(selector);
        if (input && document.activeElement !== input) input.value = S.filters[key] || '';
    }
    syncCollapsibleFilters(box);
    box.querySelectorAll('[data-density]').forEach((btn) => {
        btn.classList.toggle('on', btn.dataset.density === (state.settings.density || 'compact'));
    });
}

function buildFilterBar() {
    const bar = document.createElement('div');
    bar.className = 'filterbar';
    bar.innerHTML = `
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
      <label class="toglabel"><input type="checkbox" data-only-available>只看有票</label>
      <div class="fgroup strict-group" title="严格匹配站点：只保留出发 / 到达站与所选站点完全一致的车次，过滤同城附近车站；两个都取消则不限制">
        <span class="lbl">严格筛选</span>
        <button type="button" class="tog" data-strict="from">出发</button>
        <button type="button" class="tog" data-strict="to">到达</button>
      </div>
      <div class="multi-select" data-seat-multi>
        <button type="button" class="ms-trigger" data-seat-trigger aria-haspopup="true" aria-expanded="false" title="按席别筛选（可多选）">
          <span class="ms-value" data-seat-value>席别不限</span>
          <span class="ms-arrow">▾</span>
        </button>
        <div class="ms-menu" data-seat-menu hidden>
          <label class="ms-option"><input type="checkbox" data-seat-all><span>席别不限</span></label>
          <div class="ms-divider"></div>
          ${SEAT_FILTER_OPTIONS.map((o) => `<label class="ms-option"><input type="checkbox" data-seat-option value="${esc(o.value)}"><span>${esc(o.label)}</span></label>`).join('')}
        </div>
      </div>
      <div class="multi-select keyword-multi" data-keyword-multi>
        <button type="button" class="ms-trigger keyword-trigger" data-keyword-trigger aria-haspopup="true" aria-expanded="false" title="从当前查询结果中选择车次或标签（可多选）">
          <span class="ms-value" data-keyword-value>车次 / 标签</span>
          <span class="ms-arrow">▾</span>
        </button>
        <div class="ms-menu keyword-menu" data-keyword-menu hidden>
          <div data-keyword-options><div class="ms-empty">查询后可从结果中选择车次或标签</div></div>
        </div>
      </div>
      <div class="sortbar">
        <span>排序</span>
        <select data-sort>
          <option value="startTime-asc">出发时间 早→晚</option>
          <option value="startTime-desc">出发时间 晚→早</option>
          <option value="arriveTime-asc">到达时间 早→晚</option>
          <option value="arriveTime-desc">到达时间 晚→早</option>
          <option value="duration-asc">历时 短→长</option>
          <option value="duration-desc">历时 长→短</option>
          <option value="price-asc">最低价 低→高</option>
          <option value="price-desc">最低价 高→低</option>
        </select>
        <div class="density">
          <button type="button" data-density="compact">紧凑</button>
          <button type="button" data-density="comfortable">舒适</button>
        </div>
      </div>`;
    bar.addEventListener('click', (e) => {
        const toggleBtn = e.target.closest('[data-toggle-filter]');
        if (toggleBtn) {
            const key = toggleBtn.dataset.toggleFilter;
            if (key in S.expandedPanels) {
                S.expandedPanels[key] = !S.expandedPanels[key];
                syncCollapsibleFilters(bar);
            }
            return;
        }
        const flagBtn = e.target.closest('[data-flag]');
        if (flagBtn) {
            const flag = flagBtn.dataset.flag;
            if (flag === '') S.filters.flags = [];
            else if (S.filters.flags.includes(flag)) S.filters.flags = S.filters.flags.filter((x) => x !== flag);
            else S.filters.flags = [...S.filters.flags, flag];
            updateFilterControls();
            renderTable();
            renderStatus();
            return;
        }
        const slotBtn = e.target.closest('[data-slot]');
        if (slotBtn) {
            S.filters.timeSlot = slotBtn.dataset.slot;
            updateFilterControls();
            renderTable();
            renderStatus();
            return;
        }
        const strictBtn = e.target.closest('[data-strict]');
        if (strictBtn) {
            const key = strictBtn.dataset.strict === 'from' ? 'strictFrom' : 'strictTo';
            S.filters[key] = !S.filters[key];
            updateFilterControls();
            renderTable();
            renderStatus();
            return;
        }
        const clearTimeBtn = e.target.closest('[data-clear-time]');
        if (clearTimeBtn) {
            S.filters.startFrom = '';
            S.filters.startTo = '';
            S.filters.arriveFrom = '';
            S.filters.arriveTo = '';
            updateFilterControls();
            renderTable();
            renderStatus();
            return;
        }
        const clearDurationBtn = e.target.closest('[data-clear-duration]');
        if (clearDurationBtn) {
            S.filters.durationMin = '';
            S.filters.durationMax = '';
            updateFilterControls();
            renderTable();
            renderStatus();
            return;
        }
        const densityBtn = e.target.closest('[data-density]');
        if (densityBtn) {
            const density = densityBtn.dataset.density === 'comfortable' ? 'comfortable' : 'compact';
            saveSettings({ density }).catch(() => undefined);
            state.settings.density = density;
            updateFilterControls();
            renderTable();
        }
    });
    const timeBindings = [
        ['[data-start-from]', 'startFrom'],
        ['[data-start-to]', 'startTo'],
        ['[data-arrive-from]', 'arriveFrom'],
        ['[data-arrive-to]', 'arriveTo'],
    ];
    for (const [selector, key] of timeBindings) {
        bar.querySelector(selector).addEventListener('change', (e) => {
            S.filters[key] = e.target.value || '';
            syncCollapsibleFilters(bar);
            renderTable();
            renderStatus();
        });
    }
    const durationInputs = [
        ['[data-duration-min]', 'durationMin'],
        ['[data-duration-max]', 'durationMax'],
    ];
    for (const [selector, key] of durationInputs) {
        const input = bar.querySelector(selector);
        input.addEventListener('change', (e) => {
            const normalized = normalizeDurationText(e.target.value);
            e.target.value = normalized;
            S.filters[key] = normalized;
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
    bar.querySelector('[data-only-available]').addEventListener('change', (e) => {
        S.filters.onlyAvailable = e.target.checked;
        renderTable();
        renderStatus();
    });
    const seatMulti = bar.querySelector('[data-seat-multi]');
    const seatTrigger = seatMulti.querySelector('[data-seat-trigger]');
    const seatMenu = seatMulti.querySelector('[data-seat-menu]');
    const onSeatDocDown = (event) => {
        if (!seatMulti.contains(event.target)) closeSeatMenu();
    };
    const onSeatKeyDown = (event) => {
        if (event.key === 'Escape') {
            closeSeatMenu();
            seatTrigger.focus();
        }
    };
    function closeSeatMenu() {
        if (seatMenu.hidden) return;
        seatMenu.hidden = true;
        seatTrigger.setAttribute('aria-expanded', 'false');
        document.removeEventListener('mousedown', onSeatDocDown, true);
        document.removeEventListener('keydown', onSeatKeyDown);
    }
    function openSeatMenu() {
        seatMenu.hidden = false;
        seatTrigger.setAttribute('aria-expanded', 'true');
        document.addEventListener('mousedown', onSeatDocDown, true);
        document.addEventListener('keydown', onSeatKeyDown);
    }
    seatTrigger.addEventListener('click', () => {
        if (seatMenu.hidden) openSeatMenu();
        else closeSeatMenu();
    });
    seatMulti.querySelector('[data-seat-all]').addEventListener('change', (e) => {
        if (!e.target.checked) {
            e.target.checked = true;
            return;
        }
        S.filters.seats = [];
        updateFilterControls();
        renderTable();
        renderStatus();
    });
    seatMulti.querySelectorAll('[data-seat-option]').forEach((optionBox) => {
        optionBox.addEventListener('change', () => {
            S.filters.seats = Array.from(seatMulti.querySelectorAll('[data-seat-option]:checked')).map((x) => x.value);
            updateFilterControls();
            renderTable();
            renderStatus();
        });
    });
    const keywordMulti = bar.querySelector('[data-keyword-multi]');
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
        S.filters.keywords = Array.from(keywordMulti.querySelectorAll('[data-keyword-option]:checked')).map((x) => x.value);
        updateKeywordTrigger();
        renderTable();
        renderStatus();
    });
    bar.querySelector('[data-sort]').addEventListener('change', (e) => {
        S.filters.sort = e.target.value;
        renderTable();
        renderStatus();
    });
    enhanceTimeInputs(bar);
    return bar;
}

async function toggleExpand(ticket) {
    const key = `${ticket.start_train_code}|${S.date}`;
    if (S.expandedKey === key) {
        S.expandedKey = null;
        renderTable();
        return;
    }
    S.expandedKey = key;
    renderTable();
    if (!S.stopsCache.has(key) && !S.stopsLoading.has(key)) {
        S.stopsLoading.add(key);
        renderTable();
        try {
            const data = await api('/api/route-stations', {
                method: 'POST',
                body: { trainCode: ticket.start_train_code, date: S.date },
            });
            S.stopsCache.set(key, data);
            S.stopsErrors.delete(key);
        } catch (error) {
            S.stopsErrors.set(key, error.message);
        } finally {
            S.stopsLoading.delete(key);
            if (S.expandedKey === key) renderTable();
        }
    }
}

function defaultMonitorSeats(ticket) {
    const names = (ticket.prices || []).map((p) => p.seat_name);
    if (names.includes('二等座')) return ['二等座'];
    const candidate = names.find((n) => n !== '无座');
    return candidate ? [candidate] : [];
}

async function goStationTimetable(name, code) {
    const stationName = String(name || '').trim();
    if (!stationName) return;
    let stationCode = String(code || '').trim();
    if (!stationCode) {
        // 经停站数据不带三字码，按站名查车站数据补上（服务端也支持直接传站名，查不到时兜底）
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
            date: S.date,
        },
    });
}

async function handleTableAction(action, code) {
    const ticket = (S.results || []).find((t) => t.start_train_code === code);
    if (action === 'timetable' && code) {
        ctx?.navigate('timetable', {
            requery: { mode: 'train', trainCode: code, date: S.date },
        });
        return;
    }
    if (action === 'toggle' && ticket) {
        void toggleExpand(ticket);
        return;
    }
    if (action === 'monitor' && ticket) {
        openMonitorModal({
            from: { code: S.meta.from.code, name: S.meta.from.name },
            to: { code: S.meta.to.code, name: S.meta.to.name },
            date: S.date,
            trainCodes: [ticket.start_train_code],
            seats: defaultMonitorSeats(ticket),
        });
        return;
    }
    if (action === 'fav-train' && ticket) {
        try {
            const data = await api('/api/favorites/trains', {
                method: 'POST',
                body: {
                    trainCode: ticket.start_train_code,
                    from: { code: S.meta.from.code, name: S.meta.from.name },
                    to: { code: S.meta.to.code, name: S.meta.to.name },
                },
            });
            state.favorites = data.favorites;
            toast(`已收藏车次 ${ticket.start_train_code}（${S.meta.from.name} → ${S.meta.to.name}）`, 'success', { timeout: 2500 });
        } catch (error) {
            toast(error.message, 'error');
        }
        return;
    }
    if (action === 'copy' && code) {
        try {
            await navigator.clipboard.writeText(code);
            toast(`已复制车次 ${code}`, 'success', { timeout: 1800 });
        } catch {
            toast('复制失败，请手动选择车次号', 'warn');
        }
    }
}

async function runQuery({ recordHistory = true, auto = false } = {}) {
    if (!S.from || !S.to) {
        if (!auto) toast('请先选择出发站和到达站', 'error');
        return;
    }
    if (!S.date) {
        toast('请选择出发日期', 'error');
        return;
    }
    if (S.date < state.today) {
        toast('查询日期不能早于今天', 'error');
        return;
    }
    if (S.from.code === S.to.code) {
        if (!auto) toast('出发站和到达站不能相同', 'error');
        return;
    }
    const seq = ++S.querySeq;
    S.loading = true;
    S.calendarActive = true;
    if (!auto) {
        S.error = null;
        S.expandedKey = null;
        S.stopsErrors.clear();
        S.hits.clear();
    }
    renderStatus();
    renderTable();
    try {
        const data = await api('/api/tickets', {
            method: 'POST',
            body: { date: S.date, from: S.from.code, to: S.to.code },
        });
        if (seq !== S.querySeq) return;
        S.results = data.tickets || [];
        S.meta = { from: data.from, to: data.to, date: data.date };
        if (!auto && S.filters.keywords.length) {
            const available = new Set();
            for (const ticket of S.results) {
                available.add(ticket.start_train_code);
                for (const tag of ticket.dw_flag || []) available.add(tag);
            }
            S.filters.keywords = S.filters.keywords.filter((value) => available.has(value));
        }
        S.lastUpdated = Date.now();
        S.error = null;
        S.loading = false;
        if (recordHistory) {
            try {
                const h = await api('/api/history', {
                    method: 'POST',
                    body: {
                        type: 'direct',
                        from: { code: S.meta.from.code, name: S.meta.from.name },
                        to: { code: S.meta.to.code, name: S.meta.to.name },
                        date: S.date,
                    },
                });
                state.history = h.history || state.history;
            } catch {
                // 历史记录失败不影响查询展示
            }
        }
        renderTable();
        renderStatus();
        scheduleTimer();
        if (!auto || !S.calendar.days.length) {
            void loadCalendar({ force: false });
        }
    } catch (error) {
        if (seq !== S.querySeq) return;
        S.loading = false;
        if (auto) {
            toast(`自动刷新失败：${error.message}`, 'warn', { timeout: 4000 });
            renderStatus();
            scheduleTimer();
        } else {
            S.results = null;
            S.meta = null;
            S.error = error.message;
            clearTimer();
            renderTable();
            renderStatus();
            void loadCalendar({ force: false });
        }
    }
}

function openMonitorForRow(ticket) {
    openMonitorModal({
        from: { code: S.meta.from.code, name: S.meta.from.name },
        to: { code: S.meta.to.code, name: S.meta.to.name },
        date: S.date,
        trainCodes: [ticket.start_train_code],
        seats: defaultMonitorSeats(ticket),
    });
}

export function render(container, context) {
    ctx = context;
    rootEl = container;
    const params = context.params?.requery;
    if (params) {
        if (params.from) S.from = { code: params.from.code, name: params.from.name };
        if (params.to) S.to = { code: params.to.code, name: params.to.name };
        S.date = params.date || state.today;
        if (params.keyword !== undefined) {
            S.filters.keywords = params.keyword ? [String(params.keyword).toUpperCase()] : [];
        }
    }
    if (!S.date || S.date < state.today) S.date = state.today;
    S.autoEnabled = Boolean(state.settings.autoRefreshEnabled);
    rootEl.innerHTML = '';

    const querybar = document.createElement('div');
    querybar.className = 'querybar';
    const fromField = createStationField({
        label: '出发',
        value: S.from,
        placeholder: '出发站',
        onChange: (v) => {
            S.from = v;
        },
    });
    const toField = createStationField({
        label: '到达',
        value: S.to,
        placeholder: '到达站',
        onChange: (v) => {
            S.to = v;
        },
    });
    S.fromPicker = fromField.picker;
    S.toPicker = toField.picker;

    const qgroup = document.createElement('div');
    qgroup.className = 'qgroup';
    qgroup.appendChild(fromField.field);
    const swapBtn = document.createElement('button');
    swapBtn.className = 'swap';
    swapBtn.type = 'button';
    swapBtn.title = '交换出发站和到达站';
    swapBtn.textContent = '⇄';
    qgroup.appendChild(swapBtn);
    qgroup.appendChild(toField.field);
    querybar.appendChild(qgroup);

    const dateField = document.createElement('div');
    dateField.className = 'qfield date-field';
    dateField.innerHTML = `<label>日期</label><input type="date" aria-label="出发日期">`;
    S.dateInput = dateField.querySelector('input');
    S.dateInput.min = state.today;
    S.dateInput.value = S.date;
    S.dateInput.addEventListener('change', () => {
        if (S.dateInput.value) S.date = S.dateInput.value;
    });
    querybar.appendChild(dateField);

    const queryBtn = document.createElement('button');
    queryBtn.type = 'button';
    queryBtn.className = 'primary-btn';
    queryBtn.textContent = '查询';
    querybar.appendChild(queryBtn);

    const favRouteBtn = document.createElement('button');
    favRouteBtn.type = 'button';
    favRouteBtn.className = 'btn';
    favRouteBtn.textContent = '收藏路线';
    querybar.appendChild(favRouteBtn);

    const myFavBtn = document.createElement('button');
    myFavBtn.type = 'button';
    myFavBtn.className = 'btn';
    myFavBtn.textContent = '我的收藏';
    myFavBtn.title = '从收藏的路线中一键填入出发/到达站';
    querybar.appendChild(myFavBtn);

    rootEl.appendChild(querybar);

    swapBtn.addEventListener('click', () => {
        const a = S.fromPicker.getValue();
        const b = S.toPicker.getValue();
        S.fromPicker.setValue(b, { silent: true });
        S.toPicker.setValue(a, { silent: true });
        S.from = b;
        S.to = a;
    });
    queryBtn.addEventListener('click', () => {
        S.from = S.fromPicker.getValue();
        S.to = S.toPicker.getValue();
        S.date = S.dateInput.value;
        void runQuery({ recordHistory: true });
    });
    favRouteBtn.addEventListener('click', async () => {
        S.from = S.fromPicker.getValue();
        S.to = S.toPicker.getValue();
        if (!S.from || !S.to) {
            toast('请先选择出发站和到达站', 'error');
            return;
        }
        try {
            const data = await api('/api/favorites/routes', {
                method: 'POST',
                body: { from: S.from, to: S.to },
            });
            state.favorites = data.favorites;
            toast(`已收藏路线 ${S.from.name} → ${S.to.name}`, 'success', { timeout: 2500 });
        } catch (error) {
            toast(error.message, 'error');
        }
    });
    myFavBtn.addEventListener('click', () => {
        openRouteFavoritesMenu(myFavBtn, (route) => {
            S.fromPicker.setValue(route.from);
            S.toPicker.setValue(route.to);
            S.from = route.from;
            S.to = route.to;
            S.date = S.dateInput.value || S.date;
            toast(`已填入收藏路线并查询：${route.from.name} → ${route.to.name}`, 'success', { timeout: 2500 });
            void runQuery({ recordHistory: true });
        });
    });

    const filterbar = buildFilterBar();
    rootEl.appendChild(filterbar);
    S.els.filterbar = filterbar;

    const calendar = document.createElement('div');
    rootEl.appendChild(calendar);
    S.els.calendar = calendar;

    const tableWrap = document.createElement('div');
    tableWrap.className = 'tablebox';
    rootEl.appendChild(tableWrap);
    S.els.table = tableWrap;

    const status = document.createElement('div');
    status.className = 'statusbar';
    rootEl.appendChild(status);
    S.els.status = status;

    tableWrap.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        const actionEl = e.target.closest('[data-action]');
        if (actionEl) {
            if (actionEl.dataset.action === 'station-timetable') {
                void goStationTimetable(actionEl.dataset.stationName, actionEl.dataset.stationCode);
                return;
            }
            void handleTableAction(actionEl.dataset.action, actionEl.dataset.code);
            return;
        }
        const tr = e.target.closest('tr.data-row');
        if (tr && tr.dataset.code) {
            const ticket = (S.results || []).find((t) => t.start_train_code === tr.dataset.code);
            if (ticket) void toggleExpand(ticket);
        }
    });
    status.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        if (action === 'pause') {
            S.autoEnabled = !S.autoEnabled;
            if (S.autoEnabled) scheduleTimer();
            else {
                clearTimer();
                renderStatus();
            }
            try {
                await saveSettings({ autoRefreshEnabled: S.autoEnabled });
            } catch {
                // 忽略保存失败
            }
            return;
        }
        if (action === 'export-csv' || action === 'export-json') {
            if (!S.results || !S.meta) {
                toast('暂无可导出的查询结果', 'warn');
                return;
            }
            const format = action === 'export-csv' ? 'csv' : 'json';
            const result = exportTickets(getFilteredTickets(), S.meta, format);
            await downloadExportFile(result);
        }
    });
    calendar.addEventListener('click', (e) => {
        const dayEl = e.target.closest('.day');
        if (!dayEl || dayEl.classList.contains('loading')) return;
        const date = dayEl.dataset.date;
        if (!date) return;
        S.date = date;
        if (S.dateInput) S.dateInput.value = date;
        void runQuery({ recordHistory: true });
    });

    updateFilterControls();
    renderCalendar();
    renderTable();
    renderStatus();
    if (S.results) scheduleTimer();
    if (S.calendarActive && S.from && S.to && !params) void loadCalendar({ force: false });
    if (params) {
        // 从收藏/历史/比价页跳转过来时，表单已经填好，自动执行查询
        S.from = S.fromPicker.getValue();
        S.to = S.toPicker.getValue();
        void runQuery({ recordHistory: true });
    }
}

on('settings-changed', (settings) => {
    S.autoEnabled = Boolean(settings.autoRefreshEnabled);
    if (S.results) scheduleTimer();
    else renderStatus();
    if (rootEl) {
        updateFilterControls();
        renderTable();
        renderStatus();
    }
});

on('monitor-hit', (hit) => {
    if (!S.meta || !hit) return;
    if (
        hit.from?.code === S.meta.from.code &&
        hit.to?.code === S.meta.to.code &&
        hit.date === S.date
    ) {
        S.hits.add(hit.trainCode);
        if (state.activeTab === 'direct' && rootEl) renderTable();
    }
});
