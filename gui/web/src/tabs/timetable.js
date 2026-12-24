import { api } from '../api.js';
import { on, state } from '../state.js';
import { createStationField } from '../station-picker.js';
import { openFavoritesMenu } from '../route-favorites.js';
import { addDaysStr, downloadExportFile, esc, fmtTime, toCsv, toast } from '../ui.js';

let rootEl = null;
let ctx = null;
let querySeq = 0;

const MODE_META = {
    train: {
        label: '车次',
        action: '查询经停',
        emptyTitle: '输入车次和日期查看经停时刻表',
        emptyDesc: '例如查询 G1 在所选日期的沿途停靠站、到发时间与停留时间。',
    },
    station: {
        label: '车站',
        action: '查询车站',
        emptyTitle: '选择车站和日期查询车站时刻表',
        emptyDesc: '查看当天经过所选车站的所有车次、始发终到站、到发时间、停留时间与站台。',
    },
    stationPair: {
        label: '站站',
        action: '查询站站',
        emptyTitle: '选择出发站、到达站和日期查询站站时刻表',
        emptyDesc: '按顺序列出当天同时经过所选两个车站的车次、出发/到达时间与历时。',
    },
};

const DEFAULT_SORT = {
    train: 'time-asc',
    station: 'time-asc',
    stationPair: 'depart-asc',
};

const SORT_OPTIONS = {
    station: [
        ['time-asc', '按过站时间'],
        ['depart-asc', '按发车时间'],
        ['arrive-asc', '按到站时间'],
        ['code-asc', '按车次'],
    ],
    stationPair: [
        ['depart-asc', '按出发时间'],
        ['arrive-asc', '按到达时间'],
        ['duration-asc', '按历时'],
        ['code-asc', '按车次'],
    ],
};

// 三种收藏各自独立：车次模式收藏车次，车站模式收藏车站，站站模式收藏路线
const FAV_META = {
    train: {
        label: '收藏车次',
        title: '把当前车次保存为收藏车次',
        myTitle: '从收藏的车次中一键填入并查询车次时刻表',
    },
    station: {
        label: '收藏车站',
        title: '把当前车站保存为收藏车站',
        myTitle: '从收藏的车站中一键填入并查询车站时刻表',
    },
    stationPair: {
        label: '收藏路线',
        title: '把当前出发站 → 到达站保存为收藏路线',
        myTitle: '从收藏的路线中一键填入出发/到达站并查询站站时刻表',
    },
};

const T = {
    mode: 'train',
    date: '',
    trainCode: '',
    station: null,
    from: null,
    to: null,
    result: null,
    loading: false,
    error: null,
    lastUpdated: 0,
    filterText: '',
    sort: 'time-asc',
    dateInput: null,
    trainInput: null,
    stationPicker: null,
    fromPicker: null,
    toPicker: null,
    queryBtn: null,
    els: {},
};

function displayTime(value) {
    if (!value || value === '----' || value === '--') return '--';
    return value;
}

function parseClockMinutes(value) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
    if (!match) return null;
    return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

function stopoverText(stop, idx, total) {
    if (idx === 0 || idx === total - 1) return '—';
    const arrive = parseClockMinutes(stop.arrive_time);
    const depart = parseClockMinutes(stop.start_time);
    if (arrive === null || depart === null) return '—';
    let minutes = depart - arrive;
    if (minutes < 0) minutes += 24 * 60;
    return minutes > 0 ? `${minutes}分钟` : '—';
}

function arriveDayHint(startDate, arriveDate) {
    if (!startDate || !arriveDate || arriveDate <= startDate) return '';
    const start = Date.parse(`${startDate}T00:00:00Z`);
    const end = Date.parse(`${arriveDate}T00:00:00Z`);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
    const days = Math.round((end - start) / 86400000);
    if (days <= 0) return '';
    return days === 1 ? '次日' : `+${days}天`;
}

function dayOffsetHint(offset) {
    if (offset === null || offset === undefined) return '';
    const days = Number(offset);
    if (!Number.isFinite(days) || days === 0) return '';
    if (days === 1) return '次日';
    if (days === -1) return '前一天';
    return days > 0 ? `+${days}天` : `前${Math.abs(days)}天`;
}

function wholeTimeHtml(time, dayOffset) {
    if (!time) return '<span class="station">—</span>';
    const hint = dayOffsetHint(dayOffset);
    return `<span class="tt-time tt-whole">${esc(time)}</span>${
        hint ? `<span class="tt-sub">${esc(hint)}</span>` : ''
    }`;
}

function wholeTimeCsv(time, dayOffset) {
    if (!time) return '';
    const hint = dayOffsetHint(dayOffset);
    return hint ? `${hint} ${time}` : time;
}

function sortOptionsFor(mode) {
    return SORT_OPTIONS[mode] || [];
}

function resolveSort(mode) {
    const options = sortOptionsFor(mode);
    if (!options.length) return DEFAULT_SORT[mode] || 'time-asc';
    if (options.some(([value]) => value === T.sort)) return T.sort;
    return DEFAULT_SORT[mode] || options[0][0];
}

function filterAndSortTrains(res) {
    const mode = res.mode;
    const query = T.filterText.trim().toLowerCase();
    let list = (res.trains || []).filter((row) => {
        if (!query) return true;
        const haystack =
            mode === 'station'
                ? [row.train_code, row.origin_station, row.destination_station, row.train_class_name]
                : [
                      row.train_code,
                      row.origin_station,
                      row.destination_station,
                      row.from_station,
                      row.to_station,
                  ];
        return haystack.some((value) => String(value || '').toLowerCase().includes(query));
    });
    const sort = resolveSort(mode);
    list = list.slice().sort((a, b) => {
        let cmp = 0;
        if (sort === 'code-asc') {
            cmp = String(a.train_code || '').localeCompare(String(b.train_code || ''), 'zh-CN', {
                numeric: true,
            });
        } else if (mode === 'station') {
            const timeA =
                sort === 'depart-asc'
                    ? a.start_time || a.arrive_time || '99:99'
                    : a.arrive_time || a.start_time || '99:99';
            const timeB =
                sort === 'depart-asc'
                    ? b.start_time || b.arrive_time || '99:99'
                    : b.arrive_time || b.start_time || '99:99';
            cmp = timeA.localeCompare(timeB);
        } else {
            if (sort === 'arrive-asc') {
                cmp = `${a.arrive_date} ${a.arrive_time}`.localeCompare(
                    `${b.arrive_date} ${b.arrive_time}`
                );
            } else if (sort === 'duration-asc') {
                cmp = String(a.lishi || '').localeCompare(String(b.lishi || ''));
            } else {
                cmp = `${a.start_date} ${a.start_time}`.localeCompare(
                    `${b.start_date} ${b.start_time}`
                );
            }
        }
        if (cmp === 0) {
            cmp = String(a.train_code || '').localeCompare(String(b.train_code || ''), 'zh-CN', {
                numeric: true,
            });
        }
        return cmp;
    });
    return list;
}

function trainLinkHtml(code) {
    if (!code) return '—';
    return `<button type="button" class="code link tt-link" data-view-stops="${esc(
        code
    )}" title="查看 ${esc(code)} 次经停站">${esc(code)}</button>`;
}

function sameStationName(a, b) {
    const norm = (value) => String(value || '').trim().replace(/站$/, '');
    return norm(a) !== '' && norm(a) === norm(b);
}

// 车站名可点击，跳转到对应日期的时刻表-车站查询；
// 当前已经是该车站的时刻表（A 车站界面里的 A 车站）时输出纯文本，不挂点击事件、不响应也不发请求
function stationLink(name, date, opts = {}) {
    const value = String(name || '').trim();
    if (!value || value === '—') return '<span class="station">—</span>';
    const current = String(opts.currentStation || '').trim();
    if (current && sameStationName(current, value)) return esc(value);
    const day = date || T.result?.date || T.date || '';
    const code = String(opts.code || '').trim().toUpperCase();
    return `<span class="station-link" data-station-timetable="${esc(value)}" data-station-code="${esc(
        code
    )}" data-station-date="${esc(day)}" title="在时刻表查看 ${esc(value)} 站${day ? ` ${esc(day)}` : ''} 时刻表">${esc(value)}</span>`;
}

// 时刻表数据里的车站码不一定是电报码，统一按站名查车站库拿准确三字码
async function openStationTimetable(name, code, date) {
    const stationName = String(name || '').trim();
    if (!stationName) return;
    if (T.result?.mode === 'station' && sameStationName(T.result.station?.name, stationName)) return;
    let stationCode = '';
    try {
        const data = await api(`/api/stations/search?q=${encodeURIComponent(stationName)}`);
        const items = data.items || [];
        const exact =
            items.find((it) => it.name === stationName) ||
            items.find((it) => it.name === stationName.replace(/站$/, ''));
        if (exact) stationCode = exact.code;
    } catch {
        // 忽略，退回按站名/原码查询
    }
    if (!stationCode) stationCode = String(code || '').trim();
    ctx?.navigate('timetable', {
        requery: {
            mode: 'station',
            station: { code: stationCode || stationName, name: stationName },
            date: date || T.result?.date || T.date,
        },
    });
}

function trainPanelHtml(res) {
    const stations = res.stations || [];
    const first = stations[0] || {};
    const pills = [
        first.train_class_name ? `<span class="meta-pill">${esc(first.train_class_name)}</span>` : '',
        res.fromStation ? `<span class="meta-pill">${stationLink(res.fromStation, res.date)} 始发</span>` : '',
        res.toStation ? `<span class="meta-pill">${stationLink(res.toStation, res.date)} 终到</span>` : '',
        `<span class="meta-pill">共 ${stations.length} 站</span>`,
    ]
        .filter(Boolean)
        .join('');
    const rows = stations
        .map((stop, idx) => {
            return `<tr class="data-row">
                <td>${idx + 1}</td>
                <td><span class="code" style="font-size:13px">${stationLink(stop.station_name, res.date)}</span></td>
                <td>${esc(stop.station_train_code)}</td>
                <td>${idx === 0 ? '<span class="station">始发</span>' : `<span class="tt-time">${esc(displayTime(stop.arrive_time))}</span>`}</td>
                <td>${idx === stations.length - 1 ? '<span class="station">终到</span>' : `<span class="tt-time">${esc(displayTime(stop.start_time))}</span>`}</td>
                <td>${esc(stopoverText(stop, idx, stations.length))}</td>
                <td><span class="dur">${esc(stop.lishi || '--')}</span></td>
                <td><span class="station">${esc(stop.arrive_day_str || '--')}</span></td>
            </tr>`;
        })
        .join('');
    return `<div class="panel">
      <div class="panel-head">
        <div class="stop-header">
          <span class="code">${esc(res.trainCode || T.trainCode)} 次列车</span>
          <div class="meta-pills">${pills}</div>
        </div>
        <button type="button" class="btn small" data-export-tt>导出 CSV</button>
      </div>
      <div class="tablebox flat">
        <table class="grid timetable-table ${state.settings.density === 'comfortable' ? 'comfortable' : 'dense'}">
          <thead><tr><th>站序</th><th>车站</th><th>车次</th><th>到达时间</th><th>出发时间</th><th>停留时间</th><th>运行历时</th><th>到达日</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="statusbar"><span>查询日期：${esc(res.date)}</span><span>数据更新：${fmtTime(T.lastUpdated)}</span></div>
    </div>`;
}

function stationPanelHtml(res) {
    const total = (res.trains || []).length;
    const rows = filterAndSortTrains(res);
    const header = `<div class="stop-header">
        <span class="code">${esc(res.station?.name || '')} 站时刻表</span>
        <div class="meta-pills">
          <span class="meta-pill">${esc(res.date)}</span>
          <span class="meta-pill">共 ${total} 趟</span>
        </div>
      </div>`;
    if (!total) {
        return `<div class="panel">
          <div class="panel-head">${header}</div>
          <div class="empty"><div class="big">当天没有经过 ${esc(res.station?.name || '')} 的车次</div>可以换一天再查询。</div>
          <div class="statusbar"><span>查询日期：${esc(res.date)}</span><span>数据更新：${fmtTime(T.lastUpdated)}</span></div>
        </div>`;
    }
    const body = rows
        .map((row, idx) => {
            const arrive =
                row.is_origin || !row.arrive_time
                    ? '<span class="station">始发</span>'
                    : `<span class="tt-time">${esc(row.arrive_time)}</span>`;
            const depart =
                row.is_terminal || !row.start_time
                    ? '<span class="station">终到</span>'
                    : `<span class="tt-time">${esc(row.start_time)}</span>`;
            const stay = row.stopover_minutes ? `${row.stopover_minutes}分钟` : '—';
            return `<tr class="data-row">
                <td>${idx + 1}</td>
                <td>${trainLinkHtml(row.train_code)}</td>
                <td><span class="tg gray">${esc(row.train_class_name || '—')}</span></td>
                <td>${stationLink(row.origin_station || '—', res.date, { currentStation: res.station?.name })}</td>
                <td>${wholeTimeHtml(row.origin_depart_time, row.origin_depart_day_offset)}</td>
                <td>${arrive}</td>
                <td>${depart}</td>
                <td>${wholeTimeHtml(row.destination_arrive_time, row.destination_arrive_day_offset)}</td>
                <td>${stationLink(row.destination_station || '—', res.date, {
                    currentStation: res.station?.name,
                })}</td>
                <td>${esc(stay)}</td>
                <td><span class="station">${esc(row.platform || '—')}</span></td>
            </tr>`;
        })
        .join('');
    const emptyRow =
        rows.length === 0
            ? `<tr><td colspan="11"><div class="empty">没有符合筛选条件的车次</div></td></tr>`
            : '';
    return `<div class="panel">
      <div class="panel-head">
        ${header}
        <button type="button" class="btn small" data-export-tt>导出 CSV</button>
      </div>
      <div class="tablebox flat">
        <table class="grid timetable-table tt-station-table ${state.settings.density === 'comfortable' ? 'comfortable' : 'dense'}">
          <thead><tr>
            <th>序号</th>
            <th>车次</th>
            <th>等级</th>
            <th>始发站</th>
            <th title="整班车次从始发站出发的时间">全程出发</th>
            <th title="到达所选车站的时间">到达本站</th>
            <th title="从所选车站出发的时间">出发本站</th>
            <th title="整班车次到达终到站的时间">全程到达</th>
            <th>终到站</th>
            <th>停留</th>
            <th>站台</th>
          </tr></thead>
          <tbody>${body}${emptyRow}</tbody>
        </table>
      </div>
      <div class="statusbar"><span>查询日期：${esc(res.date)}</span><span>共 ${total} 趟</span><span>点击车次可查看经停站</span><span>数据更新：${fmtTime(T.lastUpdated)}</span></div>
    </div>`;
}

function stationPairPanelHtml(res) {
    const total = (res.trains || []).length;
    const rows = filterAndSortTrains(res);
    const fromName = res.from?.name || '';
    const toName = res.to?.name || '';
    const header = `<div class="stop-header">
        <span class="code">${stationLink(fromName, res.date, { code: res.from?.code })} → ${stationLink(
            toName,
            res.date,
            { code: res.to?.code }
        )}</span>
        <div class="meta-pills">
          <span class="meta-pill">${esc(res.date)}</span>
          <span class="meta-pill">站站时刻表</span>
          <span class="meta-pill">共 ${total} 趟</span>
        </div>
      </div>`;
    if (!total) {
        return `<div class="panel">
          <div class="panel-head">${header}</div>
          <div class="empty"><div class="big">当天没有同时经过 ${esc(fromName)} 和 ${esc(toName)} 的车次</div>可以换一天或调整车站顺序再查询。</div>
          <div class="statusbar"><span>查询日期：${esc(res.date)}</span><span>数据更新：${fmtTime(T.lastUpdated)}</span></div>
        </div>`;
    }
    const body = rows
        .map((row, idx) => {
            const dayHint = arriveDayHint(row.start_date || res.date, row.arrive_date);
            const fromCellName = row.from_station || fromName;
            const toCellName = row.to_station || toName;
            return `<tr class="data-row">
                <td>${idx + 1}</td>
                <td>${trainLinkHtml(row.train_code)}</td>
                <td>${stationLink(fromCellName, res.date, {
                    code: sameStationName(fromCellName, fromName) ? res.from?.code : '',
                })}</td>
                <td><span class="tt-time">${esc(row.start_time)}</span></td>
                <td>${stationLink(toCellName, res.date, {
                    code: sameStationName(toCellName, toName) ? res.to?.code : '',
                })}</td>
                <td><span class="tt-time">${esc(row.arrive_time)}</span>${dayHint ? `<span class="tt-sub">${esc(dayHint)}</span>` : ''}</td>
                <td><span class="dur">${esc(row.lishi || '--')}</span></td>
                <td class="tt-route"><span class="station">${stationLink(
                    row.origin_station || '—',
                    res.date
                )} → ${stationLink(row.destination_station || '—', res.date)}</span></td>
            </tr>`;
        })
        .join('');
    const emptyRow =
        rows.length === 0
            ? `<tr><td colspan="8"><div class="empty">没有符合筛选条件的车次</div></td></tr>`
            : '';
    return `<div class="panel">
      <div class="panel-head">
        ${header}
        <button type="button" class="btn small" data-export-tt>导出 CSV</button>
      </div>
      <div class="tablebox flat">
        <table class="grid timetable-table ${state.settings.density === 'comfortable' ? 'comfortable' : 'dense'}">
          <thead><tr><th>序号</th><th>车次</th><th>出发站</th><th>出发时间</th><th>到达站</th><th>到达时间</th><th>历时</th><th>始发站 → 终到站</th></tr></thead>
          <tbody>${body}${emptyRow}</tbody>
        </table>
      </div>
      <div class="statusbar"><span>查询日期：${esc(res.date)}</span><span>仅显示按顺序经过两站的车次</span><span>点击车次可查看经停站</span><span>数据更新：${fmtTime(T.lastUpdated)}</span></div>
    </div>`;
}

function updateFilterCount() {
    const host = T.els.filterHost;
    if (!host) return;
    const countEl = host.querySelector('[data-tt-count]');
    if (!countEl || !T.result || !T.result.trains) return;
    const total = T.result.trains.length;
    const visible = filterAndSortTrains(T.result).length;
    countEl.textContent =
        visible === total
            ? `共 ${total} 趟`
            : `共 ${total} 趟，当前显示 ${visible} 趟`;
}

function renderFilterbar() {
    const host = T.els.filterHost;
    if (!host) return;
    const res = T.result;
    if (!res || T.loading || T.error || res.mode === 'train' || !(res.trains || []).length) {
        host.innerHTML = '';
        return;
    }
    const options = sortOptionsFor(res.mode);
    const currentSort = resolveSort(res.mode);
    host.innerHTML = `<div class="filterbar">
      <div class="fgroup">
        <span class="lbl">筛选</span>
        <input type="text" class="text-input" data-tt-filter placeholder="车次 / 站名" value="${esc(T.filterText)}">
      </div>
      <div class="fgroup">
        <span class="lbl">排序</span>
        <select data-tt-sort>
          ${options
              .map(
                  ([value, label]) =>
                      `<option value="${esc(value)}" ${value === currentSort ? 'selected' : ''}>${esc(label)}</option>`
              )
              .join('')}
        </select>
      </div>
      <div class="sortbar"><span class="station" data-tt-count></span></div>
    </div>`;
    const input = host.querySelector('[data-tt-filter]');
    input?.addEventListener('input', () => {
        T.filterText = input.value || '';
        renderResultBody();
    });
    const select = host.querySelector('[data-tt-sort]');
    select?.addEventListener('change', () => {
        T.sort = select.value || DEFAULT_SORT[res.mode] || 'time-asc';
        renderResultBody();
    });
    updateFilterCount();
}

function renderResultBody() {
    const box = T.els.resultHost;
    if (!box) return;
    if (T.error) {
        box.innerHTML = `<div class="error-box">${esc(T.error)}</div>`;
        return;
    }
    if (T.loading) {
        const label = MODE_META[T.mode]?.label || '';
        const target =
            T.mode === 'train'
                ? ` ${esc(T.trainCode || (T.trainInput?.value || '').trim().toUpperCase())} 次`
                : T.mode === 'station'
                  ? ` ${esc(T.station?.name || '')} 站`
                  : ` ${esc(T.from?.name || '')} → ${esc(T.to?.name || '')}`;
        box.innerHTML = `<div class="panel"><div class="empty"><span class="spinner"></span> 正在查询${label}时刻表${target}…</div></div>`;
        return;
    }
    if (!T.result) {
        const meta = MODE_META[T.mode] || MODE_META.train;
        box.innerHTML = `<div class="empty"><div class="big">${esc(meta.emptyTitle)}</div>${esc(meta.emptyDesc)}</div>`;
        return;
    }
    const res = T.result;
    if (res.mode === 'train') {
        box.innerHTML = trainPanelHtml(res);
    } else if (res.mode === 'station') {
        box.innerHTML = stationPanelHtml(res);
    } else {
        box.innerHTML = stationPairPanelHtml(res);
    }
    updateFilterCount();
}

function renderResult() {
    renderFilterbar();
    renderResultBody();
}

async function exportCurrent() {
    const res = T.result;
    if (!res) return;
    let filename = '';
    let csvRows = [];
    if (res.mode === 'train') {
        const stations = res.stations || [];
        if (!stations.length) {
            toast('没有可导出的数据', 'warn');
            return;
        }
        csvRows = [['站序', '车站', '车次', '到达时间', '出发时间', '停留时间', '运行历时', '到达日']];
        stations.forEach((stop, idx) => {
            csvRows.push([
                idx + 1,
                stop.station_name,
                stop.station_train_code,
                idx === 0 ? '始发' : displayTime(stop.arrive_time),
                idx === stations.length - 1 ? '终到' : displayTime(stop.start_time),
                stopoverText(stop, idx, stations.length),
                stop.lishi || '',
                stop.arrive_day_str || '',
            ]);
        });
        filename = `12306_timetable_${res.trainCode || T.trainCode}_${res.date}.csv`;
    } else if (res.mode === 'station') {
        const rows = filterAndSortTrains(res);
        if (!rows.length) {
            toast('没有可导出的数据', 'warn');
            return;
        }
        csvRows = [['序号', '车次', '等级', '始发站', '全程出发', '到达本站', '出发本站', '全程到达', '终到站', '停留', '站台']];
        rows.forEach((row, idx) => {
            csvRows.push([
                idx + 1,
                row.train_code,
                row.train_class_name || '',
                row.origin_station || '',
                wholeTimeCsv(row.origin_depart_time, row.origin_depart_day_offset),
                row.is_origin || !row.arrive_time ? '始发' : row.arrive_time,
                row.is_terminal || !row.start_time ? '终到' : row.start_time,
                wholeTimeCsv(row.destination_arrive_time, row.destination_arrive_day_offset),
                row.destination_station || '',
                row.stopover_minutes ? `${row.stopover_minutes}分钟` : '',
                row.platform || '',
            ]);
        });
        filename = `12306_timetable_station_${res.station?.name || ''}_${res.date}.csv`;
    } else {
        const rows = filterAndSortTrains(res);
        if (!rows.length) {
            toast('没有可导出的数据', 'warn');
            return;
        }
        csvRows = [['序号', '车次', '出发站', '出发时间', '到达站', '到达时间', '历时', '始发站', '终到站']];
        rows.forEach((row, idx) => {
            csvRows.push([
                idx + 1,
                row.train_code,
                row.from_station || '',
                row.start_time,
                row.to_station || '',
                `${row.arrive_time}${arriveDayHint(row.start_date || res.date, row.arrive_date) ? `(${arriveDayHint(row.start_date || res.date, row.arrive_date)})` : ''}`,
                row.lishi || '',
                row.origin_station || '',
                row.destination_station || '',
            ]);
        });
        filename = `12306_timetable_${res.from?.name || ''}_${res.to?.name || ''}_${res.date}.csv`;
    }
    const content = toCsv(csvRows);
    await downloadExportFile({ filename, content, mime: 'text/csv', ext: '.csv' });
    toast('时刻表已导出', 'success', { timeout: 1800 });
}

async function runQuery() {
    const date = T.dateInput?.value || '';
    T.date = date;
    if (!date) {
        toast('请选择日期', 'error');
        return;
    }
    if (date < state.today) {
        toast('查询日期不能早于今天', 'error');
        return;
    }
    const maxDate = addDaysStr(state.today, 14);
    if (date > maxDate) {
        toast('查询日期超出预售期（最多可查 15 天内）', 'error');
        return;
    }
    const mode = T.mode;
    const body = { mode, date };
    if (mode === 'train') {
        const trainCode = (T.trainInput?.value || '').trim().toUpperCase();
        if (!trainCode) {
            toast('请输入车次号，例如 G1', 'error');
            T.trainInput?.focus();
            return;
        }
        T.trainCode = trainCode;
        if (T.trainInput) T.trainInput.value = trainCode;
        body.trainCode = trainCode;
    } else if (mode === 'station') {
        T.station = T.stationPicker?.getValue();
        if (!T.station) {
            toast('请选择车站', 'error');
            T.stationPicker?.focus();
            return;
        }
        body.station = T.station.code;
    } else {
        T.from = T.fromPicker?.getValue();
        T.to = T.toPicker?.getValue();
        if (!T.from) {
            toast('请选择出发站', 'error');
            T.fromPicker?.focus();
            return;
        }
        if (!T.to) {
            toast('请选择到达站', 'error');
            T.toPicker?.focus();
            return;
        }
        if (T.from.code === T.to.code) {
            toast('出发站和到达站不能相同', 'error');
            return;
        }
        body.from = T.from.code;
        body.to = T.to.code;
    }
    const seq = ++querySeq;
    T.loading = true;
    T.error = null;
    T.result = null;
    T.lastUpdated = 0;
    renderResult();
    try {
        const data = await api('/api/timetable', { method: 'POST', body });
        if (seq !== querySeq) return;
        T.result = data;
        T.lastUpdated = Date.now();
        T.loading = false;
        renderResult();
    } catch (error) {
        if (seq !== querySeq) return;
        T.loading = false;
        T.error = error.message;
        renderResult();
    }
}

function updateModeUi() {
    for (const btn of T.els.modeButtons || []) {
        btn.classList.toggle('on', btn.dataset.ttMode === T.mode);
    }
    T.els.trainFields?.classList.toggle('hidden', T.mode !== 'train');
    T.els.stationField?.classList.toggle('hidden', T.mode !== 'station');
    T.els.pairGroup?.classList.toggle('hidden', T.mode !== 'stationPair');
    if (T.queryBtn) T.queryBtn.textContent = MODE_META[T.mode]?.action || '查询时刻表';
    const favMeta = FAV_META[T.mode] || FAV_META.stationPair;
    if (T.els.favBtn) {
        T.els.favBtn.textContent = favMeta.label;
        T.els.favBtn.title = favMeta.title;
    }
    if (T.els.myFavBtn) T.els.myFavBtn.title = favMeta.myTitle;
}

function setMode(mode) {
    if (!MODE_META[mode] || T.mode === mode) return;
    querySeq++;
    T.mode = mode;
    T.loading = false;
    T.result = null;
    T.error = null;
    T.filterText = '';
    T.sort = DEFAULT_SORT[mode] || 'time-asc';
    updateModeUi();
    renderResult();
}

export function render(container, context) {
    ctx = context;
    rootEl = container;
    rootEl.innerHTML = '';
    const requery = context?.params?.requery;
    if (requery) {
        querySeq++;
        if (MODE_META[requery.mode]) T.mode = requery.mode;
        if (requery.date) T.date = requery.date;
        if (requery.mode === 'train') {
            T.trainCode = String(requery.trainCode || '').trim().toUpperCase();
        }
        if (requery.mode === 'station') {
            T.station = requery.station?.code
                ? { code: requery.station.code, name: requery.station.name || requery.station.code }
                : null;
        }
        if (requery.mode === 'stationPair') {
            T.from = requery.from?.code
                ? { code: requery.from.code, name: requery.from.name || requery.from.code }
                : null;
            T.to = requery.to?.code
                ? { code: requery.to.code, name: requery.to.name || requery.to.code }
                : null;
        }
        T.result = null;
        T.error = null;
        T.loading = false;
        T.filterText = '';
        T.sort = DEFAULT_SORT[T.mode] || 'time-asc';
    }
    if (!T.date || T.date < state.today) T.date = state.today;
    const maxDate = addDaysStr(state.today, 14);
    if (T.date > maxDate) T.date = maxDate;
    T.sort = resolveSort(T.mode);

    const querybar = document.createElement('div');
    querybar.className = 'querybar';

    const dateField = document.createElement('div');
    dateField.className = 'qfield date-field';
    dateField.style.flex = '0 0 152px';
    dateField.innerHTML = `<label>日期</label><input type="date" min="${state.today}" max="${maxDate}" value="${esc(T.date)}">`;
    T.dateInput = dateField.querySelector('input');
    T.dateInput.addEventListener('change', () => {
        T.date = T.dateInput.value;
    });
    T.dateInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') void runQuery();
    });
    querybar.appendChild(dateField);

    const modeSwitch = document.createElement('div');
    modeSwitch.className = 'mode-switch';
    modeSwitch.setAttribute('role', 'tablist');
    modeSwitch.setAttribute('aria-label', '时刻表查询方式');
    modeSwitch.innerHTML = Object.entries(MODE_META)
        .map(
            ([key, meta]) =>
                `<button type="button" role="tab" data-tt-mode="${key}">${esc(meta.label)}</button>`
        )
        .join('');
    T.els.modeButtons = Array.from(modeSwitch.querySelectorAll('[data-tt-mode]'));
    modeSwitch.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-tt-mode]');
        if (btn) setMode(btn.dataset.ttMode);
    });
    querybar.appendChild(modeSwitch);

    const trainFields = document.createElement('div');
    trainFields.className = 'qfield';
    trainFields.style.flex = '0 1 200px';
    trainFields.innerHTML = `<label>车次</label><input type="text" class="code-input" placeholder="例如 G1 / D701" value="${esc(T.trainCode)}">`;
    T.trainFields = trainFields;
    T.trainInput = trainFields.querySelector('input');
    T.trainInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') void runQuery();
    });
    querybar.appendChild(trainFields);
    T.els.trainFields = trainFields;

    const stationField = createStationField({
        label: '车站',
        value: T.station,
        placeholder: '车站 / 拼音 / 三字码',
        onChange: (value) => {
            T.station = value;
        },
    });
    stationField.field.style.flex = '1 1 260px';
    querybar.appendChild(stationField.field);
    T.els.stationField = stationField.field;
    T.stationPicker = stationField.picker;

    const pairGroup = document.createElement('div');
    pairGroup.className = 'qgroup';
    pairGroup.style.flex = '2 1 430px';
    const fromField = createStationField({
        label: '出发',
        value: T.from,
        placeholder: '出发站',
        onChange: (value) => {
            T.from = value;
        },
    });
    const swapBtn = document.createElement('button');
    swapBtn.type = 'button';
    swapBtn.className = 'swap';
    swapBtn.title = '交换出发站和到达站';
    swapBtn.textContent = '⇄';
    const toField = createStationField({
        label: '到达',
        value: T.to,
        placeholder: '到达站',
        onChange: (value) => {
            T.to = value;
        },
    });
    pairGroup.appendChild(fromField.field);
    pairGroup.appendChild(swapBtn);
    pairGroup.appendChild(toField.field);
    querybar.appendChild(pairGroup);
    T.els.pairGroup = pairGroup;
    T.fromPicker = fromField.picker;
    T.toPicker = toField.picker;
    swapBtn.addEventListener('click', () => {
        const from = T.fromPicker.getValue();
        const to = T.toPicker.getValue();
        T.fromPicker.setValue(to, { silent: true });
        T.toPicker.setValue(from, { silent: true });
        T.from = to;
        T.to = from;
    });

    const queryBtn = document.createElement('button');
    queryBtn.type = 'button';
    queryBtn.className = 'primary-btn';
    queryBtn.addEventListener('click', () => void runQuery());
    querybar.appendChild(queryBtn);
    T.queryBtn = queryBtn;

    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = 'btn';
    favBtn.textContent = '收藏车次';
    querybar.appendChild(favBtn);

    const myFavBtn = document.createElement('button');
    myFavBtn.type = 'button';
    myFavBtn.className = 'btn';
    myFavBtn.textContent = '我的收藏';
    querybar.appendChild(myFavBtn);
    rootEl.appendChild(querybar);
    T.els.favBtn = favBtn;
    T.els.myFavBtn = myFavBtn;

    favBtn.addEventListener('click', async () => {
        try {
            if (T.mode === 'train') {
                const trainCode = (T.trainInput?.value || '').trim().toUpperCase();
                if (!trainCode) {
                    toast('请输入车次号，例如 G1', 'error');
                    T.trainInput?.focus();
                    return;
                }
                const data = await api('/api/favorites/trains', {
                    method: 'POST',
                    body: { trainCode },
                });
                state.favorites = data.favorites;
                toast(`已收藏车次 ${trainCode}`, 'success', { timeout: 2500 });
                return;
            }
            if (T.mode === 'station') {
                const station = T.stationPicker?.getValue();
                if (!station) {
                    toast('请先选择车站', 'error');
                    T.stationPicker?.focus();
                    return;
                }
                const data = await api('/api/favorites/stations', {
                    method: 'POST',
                    body: { code: station.code, name: station.name },
                });
                state.favorites = data.favorites;
                toast(`已收藏车站 ${station.name}`, 'success', { timeout: 2500 });
                return;
            }
            const from = T.fromPicker.getValue();
            const to = T.toPicker.getValue();
            if (!from || !to) {
                toast('请先选择出发站和到达站', 'error');
                return;
            }
            if (from.code === to.code) {
                toast('出发站和到达站不能相同', 'error');
                return;
            }
            const data = await api('/api/favorites/routes', { method: 'POST', body: { from, to } });
            state.favorites = data.favorites;
            toast(`已收藏路线 ${from.name} → ${to.name}`, 'success', { timeout: 2500 });
        } catch (error) {
            toast(error.message, 'error');
        }
    });
    myFavBtn.addEventListener('click', () => {
        if (T.mode === 'train') {
            openFavoritesMenu(myFavBtn, 'trains', (item) => {
                if (T.mode !== 'train') setMode('train');
                if (T.trainInput) T.trainInput.value = item.trainCode;
                T.trainCode = item.trainCode;
                T.date = T.dateInput?.value || T.date;
                toast(`已填入收藏车次并查询：${item.trainCode}`, 'success', { timeout: 2500 });
                void runQuery();
            });
            return;
        }
        if (T.mode === 'station') {
            openFavoritesMenu(myFavBtn, 'stations', (item) => {
                if (T.mode !== 'station') setMode('station');
                const station = { code: item.code, name: item.name };
                T.stationPicker.setValue(station);
                T.station = station;
                T.date = T.dateInput?.value || T.date;
                toast(`已填入收藏车站并查询：${station.name}`, 'success', { timeout: 2500 });
                void runQuery();
            });
            return;
        }
        openFavoritesMenu(myFavBtn, 'routes', (route) => {
            if (T.mode !== 'stationPair') setMode('stationPair');
            T.fromPicker.setValue(route.from);
            T.toPicker.setValue(route.to);
            T.from = route.from;
            T.to = route.to;
            T.date = T.dateInput?.value || T.date;
            toast(`已填入收藏路线并查询：${route.from.name} → ${route.to.name}`, 'success', {
                timeout: 2500,
            });
            void runQuery();
        });
    });

    const filterHost = document.createElement('div');
    rootEl.appendChild(filterHost);
    T.els.filterHost = filterHost;

    const resultHost = document.createElement('div');
    resultHost.addEventListener('click', (e) => {
        const stEl = e.target.closest('[data-station-timetable]');
        if (stEl) {
            e.preventDefault();
            e.stopPropagation();
            const stationName = stEl.dataset.stationTimetable || '';
            // 当前已经是这个车站的时刻表：不响应，避免无意义跳转和请求
            if (T.result?.mode === 'station' && sameStationName(T.result.station?.name, stationName)) return;
            void openStationTimetable(stationName, stEl.dataset.stationCode, stEl.dataset.stationDate);
            return;
        }
        const stopBtn = e.target.closest('[data-view-stops]');
        if (stopBtn) {
            const code = stopBtn.dataset.viewStops || '';
            if (!code) return;
            T.mode = 'train';
            T.trainCode = code;
            if (T.trainInput) T.trainInput.value = code;
            T.result = null;
            T.error = null;
            T.filterText = '';
            T.sort = DEFAULT_SORT.train;
            updateModeUi();
            renderResult();
            void runQuery();
            return;
        }
        if (e.target.closest('[data-export-tt]')) {
            void exportCurrent();
        }
    });
    rootEl.appendChild(resultHost);
    T.els.resultHost = resultHost;

    updateModeUi();
    renderResult();
    if (requery) {
        if (T.trainInput) T.trainInput.value = T.trainCode;
        void runQuery();
    }
}

on('settings-changed', () => {
    if (rootEl && T.result && !T.loading) renderResultBody();
});
