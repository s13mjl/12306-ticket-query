import { api } from '../api.js';
import { on, state } from '../state.js';
import { createStationField } from '../station-picker.js';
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

const I = {
    from: null,
    to: null,
    date: '',
    showWZ: false,
    limitedNum: 10,
    results: null,
    baseResults: null,
    meta: null,
    loading: false,
    error: null,
    middleFilterLoading: false,
    lastUpdated: 0,
    querySeq: 0,
    middleSeq: 0,
    queryRouteSig: '',
    transferStations: [],
    fallbackStations: [],
    transferStationsQuerySig: '',
    transferStationsSig: '',
    transferStationsLoading: false,
    transferStationsError: false,
    transferStationsPartial: false,
    expanded: new Set(),
    fromPicker: null,
    toPicker: null,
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
        trains: [],
        middles: [],
        sort: 'startTime-asc',
    },
    expandedPanels: { time: false, duration: false },
    calendar: { signature: '', loading: false, days: [], meta: null, error: null },
    calendarActive: false,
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

function planHasAvailableTickets(plan) {
    const legs = plan.ticketList || [];
    if (!legs.length) return false;
    return legs.every((leg) => (leg.prices || []).some((price) => seatInfo(price.num).available));
}

function getFilteredPlans() {
    if (!I.results) return [];
    const f = I.filters;
    const slot = TIME_SLOTS.find((s) => s.key === f.timeSlot) || TIME_SLOTS[0];
    let list = I.results.filter((plan) => {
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
        if (I.meta) {
            const legs = plan.ticketList || [];
            const firstLeg = legs[0] || {};
            const lastLeg = legs[legs.length - 1] || {};
            if (
                f.strictFrom &&
                !isSameStation(
                    firstLeg.from_station || plan.from_station_name,
                    firstLeg.from_station_telecode || plan.from_station_code,
                    I.meta.from
                )
            ) {
                return false;
            }
            if (
                f.strictTo &&
                !isSameStation(
                    lastLeg.to_station || plan.end_station_name,
                    lastLeg.to_station_telecode || plan.end_station_code,
                    I.meta.to
                )
            ) {
                return false;
            }
        }
        if (f.trains.length) {
            const codes = [
                plan.start_train_code,
                ...(plan.ticketList || []).map((t) => t.start_train_code),
            ];
            if (!f.trains.some((value) => codes.includes(value))) return false;
        }
        if (f.middles.length) {
            const middle = String(plan.middle_station_name || '').replace(/\s+/g, '');
            const matched = f.middles.some(
                (name) => String(name || '').replace(/\s+/g, '') === middle
            );
            if (!matched) return false;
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
        }
        if (cmp === 0) cmp = String(a.start_time).localeCompare(String(b.start_time));
        return cmp * dir;
    });
    return list;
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
        <div class="leg-head"><span class="leg-code">${esc(leg.start_train_code)}</span><span class="leg-time">${esc(leg.start_time)} → ${esc(leg.arrive_time)}</span>${saleHintHtml(leg, true)}</div>
        <div class="leg-seats">${seats || '<span class="station">—</span>'}</div>
    </div></td>`;
}

function planDetailHtml(plan) {
    const legs = plan.ticketList || [];
    return `<tr class="detail-row"><td colspan="7"><div class="detail-panel">
      <div style="margin-bottom:4px">换乘站：<b style="color:var(--text)">${esc(plan.middle_station_name)}</b> · 换乘等待 ${esc(plan.wait_time || '--')} · 总历时 ${esc(plan.lishi || '--')} · 换乘类型 ${esc(transferLabel(plan).text)}</div>
      ${legs
          .map((leg, idx) => {
              const prices = leg.prices || [];
              return `<div class="leg-title">第 ${idx + 1} 程：${esc(leg.start_train_code)} ${esc(leg.from_station)} ${esc(leg.start_time)} → ${esc(leg.to_station)} ${esc(leg.arrive_time)}（历时 ${esc(leg.lishi)}）${saleHintHtml(leg, true)}</div>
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
    updateFilterMultiSelects();
    if (I.error) {
        box.innerHTML = `<div class="error-box">${esc(I.error)}</div>`;
        return;
    }
    if (I.middleFilterLoading) {
        box.innerHTML = `<div class="empty"><span class="spinner"></span> 正在加载所选中转站方案…</div>`;
        return;
    }
    if (!I.results && I.loading) {
        box.innerHTML = `<div class="empty"><span class="spinner"></span> 正在查询 12306 中转方案…</div>`;
        return;
    }
    if (!I.results) {
        box.innerHTML = `<div class="empty"><div class="big">选择出发站、到达站和日期查询中转方案</div>查询后可在下方「中转站」筛选器中多选所有可行中转站，支持同车换乘、同站换乘、换站换乘。</div>`;
        return;
    }
    const filtered = getFilteredPlans();
    I.filtered = filtered;
    if (!filtered.length) {
        const strictParts = [];
        if (I.filters.strictFrom) strictParts.push('出发');
        if (I.filters.strictTo) strictParts.push('到达');
        const strictHint = strictParts.length
            ? `（当前启用了严格筛选：${strictParts.join(' + ')}，可尝试关闭它以包含附近车站）`
            : '';
        box.innerHTML = `<div class="empty"><div class="big">没有符合条件的中转方案</div>${I.results.length ? `试试放宽筛选条件${esc(strictHint)}或换一天查询。` : '当天未查到可衔接的中转方案，换个日期或路线试试。'}</div>`;
        return;
    }
    const buyUrl = buildBuyUrl(I.meta.from.name, I.meta.from.code, I.meta.to.name, I.meta.to.code, I.date);
    const rows = filtered
        .map((plan, idx) => {
            const key = `${plan.start_date}|${plan.start_time}|${plan.start_train_code}|${plan.middle_station_name}|${plan.arrive_time}|${idx}`;
            const expanded = I.expanded.has(key);
            const tr = transferLabel(plan);
            const legs = plan.ticketList || [];
            const legCells = [0, 1].map((i) => legCompactHtml(legs[i])).join('');
            const dateLine = `${plan.start_date}${plan.arrive_date && plan.arrive_date !== plan.start_date ? ' → ' + esc(plan.arrive_date) : ''} · 历时 ${esc(plan.lishi)}`;
            const row = `<tr class="data-row ${expanded ? 'selected' : ''}" data-key="${esc(key)}">
                <td><div class="time" style="font-size:13px">${esc(plan.start_time)} → ${esc(plan.arrive_time)}</div><div class="station">${dateLine}</div></td>
                <td><div class="route-line">${esc(plan.from_station_name)} → ${esc(plan.middle_station_name)} → ${esc(plan.end_station_name)}</div></td>
                <td><div class="transfer-cell"><span class="tg ${tr.cls}">${esc(tr.text)}</span><span class="station">等待 ${esc(plan.wait_time || '--')}</span></div></td>
                <td><span class="code" style="font-size:13px">${esc(legs.map((l) => l.start_train_code).join(' → '))}</span></td>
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
      <thead><tr><th>出发 / 到达</th><th>路线</th><th>换乘</th><th>车次</th><th>第一程</th><th>第二程</th><th>操作</th></tr></thead>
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

function renderCalendar() {
    const box = I.els.calendar;
    if (!box) return;
    if (!I.calendarActive || !I.from || !I.to) {
        box.innerHTML = '';
        return;
    }
    const range = calendarRange(I.date);
    const sig = `${I.from.code}|${I.to.code}|${
        I.showWZ ? '1' : '0'
    }|${range.start}|${range.end}`;
    const activeSig = I.calendar.signature === sig;
    const days = activeSig ? I.calendar.days : [];
    const loading = I.calendar.loading || !activeSig;
    if (I.calendar.error && activeSig && !loading) {
        box.innerHTML = `<div class="infobar warn"><span class="ico">!</span><div class="grow">7 日价格条加载失败：${esc(I.calendar.error)}</div></div>`;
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
            const tip =
                day?.error ||
                [day?.statusText, day?.priceTrain].filter(Boolean).join(' · ');
            return `<div class="day ${date === I.date ? 'active' : ''} ${loading ? 'loading' : ''}" data-date="${date}" title="${esc(tip)}">
                <small>${shortDateCN(date)} ${esc(dayLabel(date, state.today))}</small>
                <strong>${esc(price)}</strong>
                <span class="${statusClass}">${esc(statusText)}</span>
            </div>`;
        })
        .join('')}</div>`;
}

async function loadCalendar({ force = false } = {}) {
    if (!I.calendarActive || !I.from || !I.to) return;
    const range = calendarRange(I.date);
    const sig = `${I.from.code}|${I.to.code}|${
        I.showWZ ? '1' : '0'
    }|${range.start}|${range.end}`;
    if (!force && I.calendar.signature === sig) {
        if (I.calendar.days.length || I.calendar.loading) {
            renderCalendar();
            return;
        }
    }
    I.calendar = { signature: sig, loading: true, days: [], meta: null, error: null };
    renderCalendar();
    try {
        const data = await api('/api/interline-price-calendar', {
            method: 'POST',
            body: {
                from: I.from.code,
                to: I.to.code,
                middleStation: '',
                showWZ: I.showWZ,
                startDate: range.start,
                endDate: range.end,
                limitedNum: 10,
            },
        });
        if (I.calendar.signature !== sig) return;
        I.calendar = { signature: sig, loading: false, days: data.days || [], meta: data, error: null };
        renderCalendar();
    } catch (error) {
        if (I.calendar.signature !== sig) return;
        I.calendar = { signature: sig, loading: false, days: [], meta: null, error: error.message };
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
        : I.middleFilterLoading
          ? '正在加载所选中转站方案…'
          : I.lastUpdated
            ? `数据更新于 ${fmtTime(I.lastUpdated)}`
            : '尚未查询';
    el.innerHTML = `<span><i class="dot"></i>${esc(updateText)}</span>
      <span>共 <span class="count">${total}</span> 个方案，已筛出 <span class="count">${filtered.length}</span> 个</span>
      <div class="right"><span>导出：<button class="btn link" data-action="export-csv">CSV</button> / <button class="btn link" data-action="export-json">JSON</button></span></div>`;
}

function middleStationsFromPlans(plans) {
    const stations = [];
    const seen = new Set();
    for (const plan of plans || []) {
        const name = String(plan.middle_station_name || '').trim();
        if (!name || /[-→]/.test(name) || seen.has(name)) continue;
        seen.add(name);
        let code = String(plan.middle_station_code || '').trim().toUpperCase();
        if (!/^[A-Z]{3}$/.test(code)) code = '';
        stations.push({ code, name, city: '' });
    }
    return stations;
}

function allTransferStations() {
    const map = new Map();
    for (const station of I.transferStations || []) {
        const name = String(station.name || '').trim();
        if (!name) continue;
        map.set(name, {
            code: String(station.code || '').trim().toUpperCase(),
            name,
            city: station.city || '',
        });
    }
    for (const station of I.fallbackStations || []) {
        const existing = map.get(station.name);
        if (!existing) map.set(station.name, { ...station });
        else if (!existing.code && station.code) existing.code = station.code;
    }
    return [...map.values()];
}

function currentQuerySig() {
    return I.from && I.to && I.date ? `${I.date}|${I.from.code}|${I.to.code}` : '';
}

function buildInterlineBody(middleCodes = []) {
    return {
        date: I.date,
        from: I.from.code,
        to: I.to.code,
        middleStation: '',
        middleStations: middleCodes,
        showWZ: I.showWZ,
        // 勾选“只看有票”时仅查询官方有票方案；默认同时补齐候补/无票联程
        includeNoTicket: !I.filters.onlyAvailable,
        limitedNum: I.limitedNum,
    };
}

async function loadTransferStations(force = false) {
    if (!I.from || !I.to || !I.date) return;
    const sig = currentQuerySig();
    if (!force && (I.transferStationsLoading || I.transferStationsSig === sig)) return;
    if (I.transferStationsQuerySig !== sig) {
        I.transferStationsQuerySig = sig;
        I.transferStations = [];
        I.transferStationsSig = '';
        I.transferStationsPartial = false;
        I.transferStationsError = false;
    }
    I.transferStationsLoading = true;
    I.transferStationsError = false;
    I.transferStationsPartial = false;
    updateFilterMultiSelects();
    try {
        const data = await api('/api/interline/transfer-stations', {
            method: 'POST',
            body: { date: I.date, from: I.from.code, to: I.to.code },
        });
        if (currentQuerySig() !== sig) return;
        I.transferStations = Array.isArray(data.stations) ? data.stations : [];
        I.transferStationsPartial = Boolean(data.partial);
        // 部分数据不记为已完成，下次打开筛选器或点重试时会再尝试补全
        I.transferStationsSig = data.partial ? '' : sig;
        I.transferStationsLoading = false;
        I.transferStationsError = false;
        updateFilterMultiSelects();
        renderTable();
        renderStatus();
    } catch {
        if (currentQuerySig() !== sig) return;
        I.transferStationsLoading = false;
        I.transferStationsError = true;
        I.transferStationsPartial = false;
        updateFilterMultiSelects();
    }
}

async function applyMiddleFilter() {
    if (!I.meta) return;
    const selectedNames = (I.filters.middles || []).slice();
    if (!selectedNames.length) {
        I.middleSeq++;
        I.middleFilterLoading = false;
        I.results = I.baseResults || [];
        renderTable();
        renderStatus();
        return;
    }
    const options = allTransferStations();
    const selected = selectedNames.map(
        (name) => options.find((item) => item.name === name) || { name, code: '' }
    );
    const codes = [
        ...new Set(
            selected
                .map((item) => String(item.code || '').toUpperCase())
                .filter((code) => /^[A-Z]{3}$/.test(code))
        ),
    ];
    const specialNames = selected
        .filter((item) => !/^[A-Z]{3}$/.test(String(item.code || '').toUpperCase()))
        .map((item) => item.name);
    const seq = ++I.middleSeq;
    if (!codes.length) {
        I.middleFilterLoading = false;
        I.results = (I.baseResults || []).filter((plan) =>
            specialNames.includes(String(plan.middle_station_name || '').trim())
        );
        renderTable();
        renderStatus();
        return;
    }
    I.middleFilterLoading = true;
    renderTable();
    renderStatus();
    try {
        const data = await api('/api/interline', {
            method: 'POST',
            body: buildInterlineBody(codes),
        });
        if (seq !== I.middleSeq) return;
        let plans = data.plans || [];
        if (specialNames.length) {
            const extra = (I.baseResults || []).filter((plan) =>
                specialNames.includes(String(plan.middle_station_name || '').trim())
            );
            const seen = new Set(plans.map((plan) => `${plan.start_date}|${plan.start_time}|${plan.start_train_code}|${plan.middle_station_name}|${plan.arrive_time}`));
            for (const plan of extra) {
                const key = `${plan.start_date}|${plan.start_time}|${plan.start_train_code}|${plan.middle_station_name}|${plan.arrive_time}`;
                if (seen.has(key)) continue;
                seen.add(key);
                plans.push(plan);
            }
        }
        I.results = plans;
        I.middleFilterLoading = false;
        renderTable();
        renderStatus();
    } catch (error) {
        if (seq !== I.middleSeq) return;
        I.middleFilterLoading = false;
        I.results = (I.baseResults || []).filter((plan) =>
            selectedNames.includes(String(plan.middle_station_name || '').trim())
        );
        toast(`加载所选中转站方案失败：${error.message}`, 'error');
        renderTable();
        renderStatus();
    }
}

function filterOptionsFromResults() {
    const trains = [];
    const middles = [];
    const seenTrains = new Set();
    const seenMiddles = new Set();
    for (const plan of I.results || []) {
        const codes = [plan.start_train_code, ...(plan.ticketList || []).map((t) => t.start_train_code)];
        for (const code of codes) {
            if (code && !seenTrains.has(code)) {
                seenTrains.add(code);
                trains.push(code);
            }
        }
        const middle = String(plan.middle_station_name || '').trim();
        if (middle && !seenMiddles.has(middle)) {
            seenMiddles.add(middle);
            middles.push(middle);
        }
    }
    return { trains, middles };
}

function multiFilterDisplay(values, placeholder) {
    if (!values || !values.length) return placeholder;
    if (values.length <= 2) return values.join(' + ');
    return `${values[0]} 等 ${values.length} 项`;
}

function updateMultiFilterTrigger(multi, values, placeholder, emptyTitle) {
    if (!multi) return;
    const valueEl = multi.querySelector('.ms-value');
    const trigger = multi.querySelector('.ms-trigger');
    if (valueEl) valueEl.textContent = multiFilterDisplay(values, placeholder);
    if (trigger) {
        trigger.classList.toggle('active', values.length > 0);
        trigger.title = values.length ? `已选：${values.join('、')}（点击修改）` : emptyTitle;
    }
}

function renderMultiFilterOptions(multi, items, selected, optionAttr, emptyText, groupLabel) {
    if (!multi) return;
    const box = multi.querySelector('[data-filter-options]');
    if (!box) return;
    const signature = `${I.results ? 'y' : 'n'}|${items.join('|')}`;
    if (multi.dataset.optionsSignature !== signature) {
        const selectedSet = new Set(selected);
        if (!items.length) {
            box.innerHTML = `<div class="ms-empty">${esc(emptyText)}</div>`;
        } else {
            const options = items
                .map(
                    (value) =>
                        `<label class="ms-option ${selectedSet.has(value) ? 'checked' : ''}"><input type="checkbox" ${optionAttr} value="${esc(value)}" ${selectedSet.has(value) ? 'checked' : ''}><span>${esc(value)}</span></label>`
                )
                .join('');
            box.innerHTML = `<div class="ms-group-title">${esc(groupLabel)}（${items.length}）</div><div class="kw-grid">${options}</div>`;
        }
        multi.dataset.optionsSignature = signature;
    }
    const selectedSet = new Set(selected);
    box.querySelectorAll(`[${optionAttr}]`).forEach((checkbox) => {
        checkbox.checked = selectedSet.has(checkbox.value);
        checkbox.closest('.ms-option')?.classList.toggle('checked', checkbox.checked);
    });
}

function updateFilterMultiSelects() {
    const bar = I.els.filterbar;
    if (!bar) return;
    const { trains } = filterOptionsFromResults();
    const trainMulti = bar.querySelector('[data-train-multi]');
    renderMultiFilterOptions(
        trainMulti,
        trains,
        I.filters.trains || [],
        'data-train-option',
        I.results ? '当前查询结果为空，没有可选车次' : '查询后可从结果中选择车次',
        '车次'
    );
    updateMultiFilterTrigger(
        trainMulti,
        I.filters.trains || [],
        '车次',
        '从当前中转结果中选择车次（可多选）'
    );
    const middleMulti = bar.querySelector('[data-middle-multi]');
    const middleItems = allTransferStations().map((item) => item.name);
    renderMultiFilterOptions(
        middleMulti,
        middleItems,
        I.filters.middles || [],
        'data-middle-option',
        I.transferStationsLoading
            ? '正在发现全部可行中转站…'
            : I.results
              ? '没有可选中转站'
              : '查询后可从结果中选择中转站',
        '中转站'
    );
    updateMultiFilterTrigger(
        middleMulti,
        I.filters.middles || [],
        '中转站',
        '从全部可行中转站中选择（可多选）'
    );
    const hint = middleMulti?.querySelector('[data-middle-hint]');
    if (hint) {
        if (I.transferStationsLoading) {
            hint.innerHTML = `<span class="spinner"></span> 正在发现全部可行中转站…`;
        } else if (I.transferStationsError) {
            hint.innerHTML = `加载全部中转站失败 <button type="button" class="btn link" data-retry-stations>重试</button>`;
        } else if (I.transferStationsPartial) {
            hint.innerHTML = `已发现 ${I.transferStations.length} 个可行中转站（部分数据）<button type="button" class="btn link" data-retry-stations>重试</button>`;
        } else if (I.transferStations.length) {
            hint.innerHTML = `已发现 ${I.transferStations.length} 个可行中转站`;
        } else {
            hint.innerHTML = '';
        }
    }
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
        const key = btn.dataset.strict === 'from' ? 'strictFrom' : 'strictTo';
        btn.classList.toggle('on', Boolean(I.filters[key]));
    });
    const onlyAvailableCb = bar.querySelector('[data-only-available]');
    if (onlyAvailableCb) onlyAvailableCb.checked = Boolean(I.filters.onlyAvailable);
    updateFilterMultiSelects();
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

async function runQuery({ recordHistory = true } = {}) {
    I.from = I.fromPicker.getValue();
    I.to = I.toPicker.getValue();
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
    const seq = ++I.querySeq;
    const routeSig = `${I.date}|${I.from.code}|${I.to.code}`;
    if (I.queryRouteSig !== routeSig) {
        I.queryRouteSig = routeSig;
        I.filters.middles = [];
        I.transferStations = [];
        I.fallbackStations = [];
        I.transferStationsQuerySig = '';
        I.transferStationsSig = '';
        I.transferStationsLoading = false;
        I.transferStationsError = false;
        I.transferStationsPartial = false;
        I.baseResults = null;
        I.middleFilterLoading = false;
    }
    I.middleSeq++;
    I.loading = true;
    I.error = null;
    I.calendarActive = true;
    I.expanded.clear();
    renderTable();
    renderStatus();
    try {
        const data = await api('/api/interline', {
            method: 'POST',
            body: buildInterlineBody([]),
        });
        if (seq !== I.querySeq) return;
        I.baseResults = data.plans || [];
        I.results = I.baseResults;
        I.meta = { from: data.from, to: data.to, middle: data.middle, date: data.date };
        I.fallbackStations = middleStationsFromPlans(I.baseResults);
        const { trains } = filterOptionsFromResults();
        const trainSet = new Set(trains);
        I.filters.trains = (I.filters.trains || []).filter((value) => trainSet.has(value));
        const middleSet = new Set(allTransferStations().map((item) => item.name));
        I.filters.middles = (I.filters.middles || []).filter((value) => middleSet.has(value));
        I.lastUpdated = Date.now();
        I.loading = false;
        if (recordHistory) {
            try {
                const h = await api('/api/history', {
                    method: 'POST',
                    body: {
                        type: 'interline',
                        from: { code: I.meta.from.code, name: I.meta.from.name },
                        to: { code: I.meta.to.code, name: I.meta.to.name },
                        middle: I.meta.middle
                            ? { code: I.meta.middle.code, name: I.meta.middle.name }
                            : null,
                        date: I.date,
                    },
                });
                state.history = h.history || state.history;
            } catch {
                // 忽略历史记录失败
            }
        }
        renderTable();
        renderStatus();
        void loadCalendar({ force: false });
        if (I.filters.middles.length) void applyMiddleFilter();
    } catch (error) {
        if (seq !== I.querySeq) return;
        I.loading = false;
        I.middleFilterLoading = false;
        I.results = null;
        I.baseResults = null;
        I.meta = null;
        I.error = error.message;
        renderTable();
        renderStatus();
        void loadCalendar({ force: false });
    }
}

export function render(container, context) {
    rootEl = container;
    const params = context.params?.requery;
    if (params) {
        if (params.from) I.from = params.from;
        if (params.to) I.to = params.to;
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
      <div class="fgroup strict-group" title="严格匹配站点：只保留第一程出发站 / 最后一程到达站与所选站点完全一致的中转方案，过滤同城附近车站；两个都取消则不限制">
        <span class="lbl">严格筛选</span>
        <button type="button" class="tog" data-strict="from">出发</button>
        <button type="button" class="tog" data-strict="to">到达</button>
      </div>
      <div class="multi-select keyword-multi" data-train-multi>
        <button type="button" class="ms-trigger keyword-trigger" data-multi-trigger aria-haspopup="true" aria-expanded="false" title="从当前中转结果中选择车次（可多选）">
          <span class="ms-value">车次</span>
          <span class="ms-arrow">▾</span>
        </button>
        <div class="ms-menu keyword-menu" data-multi-menu hidden>
          <div data-filter-options><div class="ms-empty">查询后可从结果中选择车次</div></div>
        </div>
      </div>
      <div class="multi-select keyword-multi" data-middle-multi>
        <button type="button" class="ms-trigger keyword-trigger" data-multi-trigger aria-haspopup="true" aria-expanded="false" title="从全部可行中转站中选择（可多选）">
          <span class="ms-value">中转站</span>
          <span class="ms-arrow">▾</span>
        </button>
        <div class="ms-menu keyword-menu" data-multi-menu hidden>
          <div data-filter-options><div class="ms-empty">查询后可从结果中选择中转站</div></div>
          <div class="ms-hint" data-middle-hint></div>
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
        </select>
      </div>`;
    rootEl.appendChild(filterbar);
    I.els.filterbar = filterbar;

    filterbar.addEventListener('click', (e) => {
        const retryStationsBtn = e.target.closest('[data-retry-stations]');
        if (retryStationsBtn) {
            void loadTransferStations(true);
            return;
        }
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
            const key = strictBtn.dataset.strict === 'from' ? 'strictFrom' : 'strictTo';
            I.filters[key] = !I.filters[key];
            updateFilterControls();
            renderTable();
            renderStatus();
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
    const bindMultiFilter = ({ selector, optionAttr, filterKey }) => {
        const multi = filterbar.querySelector(selector);
        if (!multi) return;
        const trigger = multi.querySelector('[data-multi-trigger]');
        const menu = multi.querySelector('[data-multi-menu]');
        const onDocDown = (event) => {
            if (!multi.contains(event.target)) close();
        };
        const onKeyDown = (event) => {
            if (event.key === 'Escape') {
                close();
                trigger.focus();
            }
        };
        function close() {
            if (menu.hidden) return;
            menu.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
            document.removeEventListener('mousedown', onDocDown, true);
            document.removeEventListener('keydown', onKeyDown);
        }
        function open() {
            menu.hidden = false;
            trigger.setAttribute('aria-expanded', 'true');
            document.addEventListener('mousedown', onDocDown, true);
            document.addEventListener('keydown', onKeyDown);
        }
        trigger.addEventListener('click', () => {
            if (menu.hidden) {
                open();
                // 打开中转站筛选时才按需发现全部可行中转站，避免每次查询都请求大量数据
                if (selector === '[data-middle-multi]') void loadTransferStations(false);
            } else {
                close();
            }
        });
        multi.querySelector('[data-filter-options]').addEventListener('change', (event) => {
            if (!event.target.matches(`[${optionAttr}]`)) return;
            I.filters[filterKey] = Array.from(
                multi.querySelectorAll(`[${optionAttr}]:checked`)
            ).map((x) => x.value);
            updateFilterMultiSelects();
            if (filterKey === 'middles') {
                void applyMiddleFilter();
            } else {
                renderTable();
                renderStatus();
            }
        });
    };
    bindMultiFilter({
        selector: '[data-train-multi]',
        optionAttr: 'data-train-option',
        filterKey: 'trains',
    });
    bindMultiFilter({
        selector: '[data-middle-multi]',
        optionAttr: 'data-middle-option',
        filterKey: 'middles',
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
        if (!dayEl || dayEl.classList.contains('loading')) return;
        const date = dayEl.dataset.date;
        if (!date) return;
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
