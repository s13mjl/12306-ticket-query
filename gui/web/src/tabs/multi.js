import { api } from '../api.js';
import { on, state } from '../state.js';
import { createStationField } from '../station-picker.js';
import { openRouteFavoritesMenu } from '../route-favorites.js';
import { addDaysStr, downloadExportFile, esc, fmtTime, toCsv, toast } from '../ui.js';

let rootEl = null;
let querySeq = 0;
let requeryTimer = null;

const DEFAULT_MIN_TRANSFER = 20;
const WARNING_THRESHOLD = 15;

const SORT_OPTIONS = [
    ['transfers-desc', '中转次数 多→少'],
    ['transfers-asc', '中转次数 少→多'],
    ['depart-asc', '出发时间 早→晚'],
    ['arrive-asc', '到达时间 早→晚'],
    ['duration-asc', '总历时 短→长'],
];

const M = {
    from: null,
    to: null,
    date: '',
    minTransfer: DEFAULT_MIN_TRANSFER,
    lastQueryMin: null,
    results: null,
    meta: null,
    loading: false,
    error: null,
    lastUpdated: 0,
    filterText: '',
    sort: 'transfers-desc',
    expanded: new Set(),
    warningClosed: false,
    dateInput: null,
    fromPicker: null,
    toPicker: null,
    minInput: null,
    els: {},
};

function clampMinTransfer(value, fallback = DEFAULT_MIN_TRANSFER) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(600, Math.max(0, Math.round(num)));
}

function formatDuration(minutes) {
    if (minutes === null || minutes === undefined || !Number.isFinite(Number(minutes))) return '--';
    const total = Math.max(0, Math.round(Number(minutes)));
    const hours = Math.floor(total / 60);
    const mins = total % 60;
    if (hours <= 0) return `${mins}分钟`;
    return mins ? `${hours}小时${mins}分钟` : `${hours}小时`;
}

function dayHint(fromDate, toDate) {
    if (!fromDate || !toDate || toDate <= fromDate) return '';
    const diff = Math.round(
        (Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86400000
    );
    if (!Number.isFinite(diff) || diff <= 0) return '';
    return diff === 1 ? '次日' : `+${diff}天`;
}

function routeKey(route) {
    return route.legs
        .map(
            (leg) =>
                `${leg.train_code}|${leg.from_station}|${leg.start_date}|${leg.start_time}|${leg.to_station}|${leg.arrive_time}`
        )
        .join('>');
}

function routeStationNames(route) {
    if (!route.legs.length) return [];
    return [route.legs[0].from_station, ...route.legs.map((leg) => leg.to_station)];
}

function getVisibleRoutes() {
    const total = M.results?.routes || [];
    const query = M.filterText.trim().toLowerCase();
    let list = total.filter((route) => {
        if (!query) return true;
        const values = [...routeStationNames(route)];
        for (const leg of route.legs) {
            values.push(
                leg.train_code,
                leg.origin_station,
                leg.destination_station,
                leg.from_station,
                leg.to_station
            );
        }
        for (const transfer of route.transfers) values.push(transfer.station);
        return values.some((value) => String(value || '').toLowerCase().includes(query));
    });
    const sort = M.sort;
    list = list.slice().sort((a, b) => {
        let cmp = 0;
        if (sort === 'transfers-asc') {
            cmp = a.transfer_count - b.transfer_count;
        } else if (sort === 'transfers-desc') {
            cmp = b.transfer_count - a.transfer_count;
        } else if (sort === 'arrive-asc') {
            cmp = `${a.arrive_date} ${a.arrive_time}`.localeCompare(
                `${b.arrive_date} ${b.arrive_time}`
            );
        } else if (sort === 'duration-asc') {
            cmp = a.total_minutes - b.total_minutes;
        } else {
            cmp = `${a.start_date} ${a.start_time}`.localeCompare(
                `${b.start_date} ${b.start_time}`
            );
        }
        if (cmp === 0) {
            cmp = `${a.start_date} ${a.start_time}`.localeCompare(
                `${b.start_date} ${b.start_time}`
            );
        }
        if (cmp === 0) cmp = a.total_minutes - b.total_minutes;
        return cmp;
    });
    return list;
}

function routeDetailHtml(route) {
    const parts = [];
    route.legs.forEach((leg, idx) => {
        const previousDate = idx > 0 ? route.legs[idx - 1].arrive_date : route.start_date;
        const departDay = dayHint(previousDate, leg.start_date);
        const arriveDay = dayHint(leg.start_date, leg.arrive_date);
        parts.push(`<div class="mt-leg-row">
          <div class="mt-leg-index">${idx + 1}</div>
          <div class="mt-leg-body">
            <div class="mt-leg-head">
              <span class="code">${esc(leg.train_code)}</span>
              <span class="station">${esc(leg.origin_station || '—')} → ${esc(leg.destination_station || '—')}</span>
              <span class="dur">${esc(leg.lishi || '--')}</span>
            </div>
            <div class="mt-leg-times">
              <span><strong>${esc(leg.from_station)}</strong> ${departDay ? `<span class="tt-sub">${esc(departDay)}</span>` : ''}<span class="tt-time">${esc(leg.start_time)}</span> 开</span>
              <span class="mt-arrow">→</span>
              <span><strong>${esc(leg.to_station)}</strong> ${arriveDay ? `<span class="tt-sub">${esc(arriveDay)}</span>` : ''}<span class="tt-time">${esc(leg.arrive_time)}</span> 到</span>
            </div>
          </div>
        </div>`);
        if (idx < route.transfers.length) {
            const transfer = route.transfers[idx];
            const tight = !transfer.same_train && transfer.wait_minutes <= WARNING_THRESHOLD;
            const nextDay = dayHint(transfer.arrive_date, transfer.depart_date);
            if (transfer.same_train) {
                parts.push(`<div class="mt-transfer-row same">
                  <span class="mt-transfer-label">同车换乘</span>
                  <span class="mt-transfer-station">${esc(transfer.station)}</span>
                  <span class="station">无需下车换乘，不受换乘时间下限限制</span>
                </div>`);
            } else {
                parts.push(`<div class="mt-transfer-row ${tight ? 'tight' : ''}">
                  <span class="mt-transfer-label">换乘</span>
                  <span class="mt-transfer-station">${esc(transfer.station)}</span>
                  <span class="station">${esc(transfer.arrive_time)} 到${nextDay ? `（${esc(nextDay)}）` : ''} → ${esc(transfer.depart_time)} 开</span>
                  <span class="tg ${tight ? 'red' : 'gold'}">${tight ? '换乘较紧' : '同站换乘'}</span>
                  <span>等待 <strong>${esc(formatDuration(transfer.wait_minutes))}</strong></span>
                </div>`);
            }
        }
    });
    return `<div class="mt-detail">${parts.join('')}</div>`;
}

function routeCardHtml(route, idx) {
    const key = routeKey(route);
    const expanded = M.expanded.has(key);
    const stations = routeStationNames(route);
    const day = dayHint(route.start_date, route.arrive_date);
    const sameTrainCount = route.transfers.filter((item) => item.same_train).length;
    const pills = [
        `<span class="meta-pill">${route.transfer_count} 次中转 · ${route.legs.length} 程</span>`,
        `<span class="meta-pill">总历时 ${esc(formatDuration(route.total_minutes))}</span>`,
        `<span class="meta-pill">换乘等待 ${esc(formatDuration(route.total_wait_minutes))}</span>`,
        sameTrainCount ? `<span class="meta-pill">同车换乘 ${sameTrainCount} 次</span>` : '',
        `<span class="meta-pill">${esc(route.start_date)}</span>`,
    ]
        .filter(Boolean)
        .join('');
    const pathHtml = stations
        .map((name) => `<span class="mt-station-pill">${esc(name)}</span>`)
        .join('<span class="mt-path-arrow">→</span>');
    return `<div class="panel mt-card" data-route-index="${idx}">
      <div class="panel-head">
        <div class="stop-header">
          <span class="code mt-time-range">${esc(route.start_time)} → ${day ? `<span class="tt-sub">${esc(day)}</span>` : ''}${esc(route.arrive_time)}</span>
          <div class="meta-pills">${pills}</div>
        </div>
        <button type="button" class="btn small" data-mt-toggle="${esc(key)}">${expanded ? '收起' : '展开'}</button>
      </div>
      <div class="mt-path">${pathHtml}</div>
      ${expanded ? routeDetailHtml(route) : ''}
    </div>`;
}

function updateResultCount() {
    const countEl = M.els.filterbar?.querySelector('[data-mt-count]');
    if (!countEl) return;
    const total = M.results?.routes?.length || 0;
    if (!total) {
        countEl.textContent = '';
        return;
    }
    const visible = getVisibleRoutes().length;
    countEl.textContent =
        visible === total ? `共 ${total} 条路线` : `共 ${total} 条，当前显示 ${visible} 条`;
}

function renderResult() {
    const box = M.els.resultHost;
    if (!box) return;
    if (M.loading) {
        box.innerHTML = `<div class="panel"><div class="empty"><span class="spinner"></span> 正在规划多次中转路线，请稍候…</div></div>`;
        updateResultCount();
        return;
    }
    if (M.error) {
        box.innerHTML = `<div class="error-box">${esc(M.error)}</div>`;
        updateResultCount();
        return;
    }
    if (!M.results) {
        box.innerHTML = `<div class="empty"><div class="big">选择日期和出发/到达站，查找多次中转路线</div>无需赶时间，可经过多个不同中转站、最多 5 次中转；中转站不会重复，仅安排同站换乘。默认换乘时间 ≥ 20 分钟，同车换乘不受限制。</div>`;
        updateResultCount();
        return;
    }
    const routes = M.results.routes || [];
    if (!routes.length) {
        box.innerHTML = `<div class="empty"><div class="big">没有找到多次中转路线</div>可以尝试降低换乘时间下限、更换日期，或调整出发/到达站。</div>`;
        updateResultCount();
        return;
    }
    const visible = getVisibleRoutes();
    if (!visible.length) {
        box.innerHTML = `<div class="empty"><div class="big">没有符合筛选条件的路线</div>试试清空筛选关键词。</div>`;
        updateResultCount();
        return;
    }
    box.innerHTML = visible.map((route, idx) => routeCardHtml(route, idx)).join('');
    updateResultCount();
}

function updateWarning() {
    const warningEl = M.els.warning;
    if (!warningEl) return;
    const visible = M.minTransfer <= WARNING_THRESHOLD && !M.warningClosed;
    warningEl.hidden = !visible;
    const textEl = warningEl.querySelector('[data-mt-warning-text]');
    if (textEl && visible) {
        textEl.textContent = `换乘时间下限为 ${M.minTransfer} 分钟，换乘时间可能较为紧迫，请预留充足时间并注意站内换乘指引与检票口信息。`;
    }
}

function scheduleRequery() {
    if (requeryTimer) clearTimeout(requeryTimer);
    requeryTimer = setTimeout(() => {
        requeryTimer = null;
        if ((M.results !== null || M.loading) && M.from && M.to) {
            void runQuery();
        }
    }, 450);
}

function maybeScheduleRequery() {
    if (
        M.minTransfer !== M.lastQueryMin &&
        (M.results !== null || M.loading) &&
        M.from &&
        M.to
    ) {
        scheduleRequery();
    }
}

function commitMinTransfer(value, { normalizeInput = true, requery = true } = {}) {
    const previous = M.minTransfer;
    const next = clampMinTransfer(value, M.minTransfer);
    if (normalizeInput && M.minInput) M.minInput.value = String(next);
    M.minTransfer = next;
    if (next > WARNING_THRESHOLD) M.warningClosed = false;
    else if (previous > WARNING_THRESHOLD && next <= WARNING_THRESHOLD) M.warningClosed = false;
    updateWarning();
    if (requery) maybeScheduleRequery();
}

async function exportRoutes() {
    const routes = getVisibleRoutes();
    if (!routes.length) {
        toast('没有可导出的路线', 'warn');
        return;
    }
    const rows = [
        [
            '路线序号',
            '中转次数',
            '总历时',
            '总换乘等待(分钟)',
            '程',
            '车次',
            '出发站',
            '出发时间',
            '到达站',
            '到达时间',
            '车次历时',
            '到站日期',
            '换乘站',
            '同站换乘等待(分钟)',
            '同车换乘',
        ],
    ];
    routes.forEach((route, idx) => {
        route.legs.forEach((leg, legIndex) => {
            const transfer = legIndex < route.transfers.length ? route.transfers[legIndex] : null;
            rows.push([
                idx + 1,
                route.transfer_count,
                formatDuration(route.total_minutes),
                route.total_wait_minutes,
                legIndex + 1,
                leg.train_code,
                leg.from_station,
                leg.start_time,
                leg.to_station,
                leg.arrive_time,
                leg.lishi,
                leg.arrive_date,
                transfer ? transfer.station : '',
                transfer ? transfer.wait_minutes : '',
                transfer ? (transfer.same_train ? '是' : '否') : '',
            ]);
        });
    });
    const filename = `12306_multi_transfer_${M.meta?.from?.name || M.from?.name || ''}_${M.meta?.to?.name || M.to?.name || ''}_${M.date}.csv`;
    await downloadExportFile({ filename, content: toCsv(rows), mime: 'text/csv', ext: '.csv' });
    toast('多次中转路线已导出', 'success', { timeout: 1800 });
}

async function runQuery() {
    if (requeryTimer) {
        clearTimeout(requeryTimer);
        requeryTimer = null;
    }
    const from = M.fromPicker?.getValue();
    const to = M.toPicker?.getValue();
    const date = M.dateInput?.value || '';
    if (!from) {
        toast('请选择出发站', 'error');
        M.fromPicker?.focus();
        return;
    }
    if (!to) {
        toast('请选择到达站', 'error');
        M.toPicker?.focus();
        return;
    }
    if (from.code === to.code) {
        toast('出发站和到达站不能相同', 'error');
        return;
    }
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
    if (M.minInput) {
        const normalized = clampMinTransfer(M.minInput.value, M.minTransfer);
        M.minInput.value = String(normalized);
        M.minTransfer = normalized;
        updateWarning();
    }
    M.from = from;
    M.to = to;
    M.date = date;
    M.lastQueryMin = M.minTransfer;
    const seq = ++querySeq;
    M.loading = true;
    M.error = null;
    M.results = null;
    M.expanded.clear();
    renderResult();
    renderStatus();
    try {
        const data = await api('/api/multi-transfer', {
            method: 'POST',
            body: {
                date,
                from: from.code,
                to: to.code,
                minTransferMinutes: M.minTransfer,
            },
        });
        if (seq !== querySeq) return;
        M.results = data;
        M.meta = {
            from: data.from,
            to: data.to,
            date: data.date,
            minTransferMinutes: data.min_transfer_minutes,
            maxTransfers: data.max_transfers,
        };
        M.lastUpdated = Date.now();
        M.loading = false;
        renderResult();
        renderStatus();
    } catch (error) {
        if (seq !== querySeq) return;
        M.loading = false;
        M.error = error.message;
        renderResult();
        renderStatus();
    }
}

function renderStatus() {
    const status = M.els.status;
    if (!status) return;
    if (M.loading) {
        status.innerHTML = `<span><span class="spinner"></span> 正在搜索多次中转路线…</span>`;
        return;
    }
    const parts = [];
    if (M.lastUpdated) parts.push(`数据更新于 ${fmtTime(M.lastUpdated)}`);
    if (M.meta) {
        parts.push(
            `最低换乘 ${M.meta.minTransferMinutes} 分钟 · 最多 ${M.meta.maxTransfers} 次中转`
        );
    }
    if (M.results?.routes?.length) parts.push(`共 ${M.results.routes.length} 条路线`);
    status.innerHTML = `<span>${esc(parts.join(' · ') || '选择出发站、到达站和日期后查询')}</span>`;
}

export function render(container) {
    rootEl = container;
    rootEl.innerHTML = '';
    if (!M.date || M.date < state.today) M.date = state.today;
    const maxDate = addDaysStr(state.today, 14);
    if (M.date > maxDate) M.date = maxDate;

    const querybar = document.createElement('div');
    querybar.className = 'querybar';
    const dateField = document.createElement('div');
    dateField.className = 'qfield date-field';
    dateField.innerHTML = `<label>日期</label><input type="date" min="${state.today}" max="${maxDate}" value="${esc(M.date)}">`;
    M.dateInput = dateField.querySelector('input');
    M.dateInput.addEventListener('change', () => {
        M.date = M.dateInput.value;
    });
    M.dateInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') void runQuery();
    });
    querybar.appendChild(dateField);

    const group = document.createElement('div');
    group.className = 'qgroup';
    const fromField = createStationField({
        label: '出发',
        value: M.from,
        placeholder: '出发站',
        onChange: (value) => {
            M.from = value;
        },
    });
    const swapBtn = document.createElement('button');
    swapBtn.type = 'button';
    swapBtn.className = 'swap';
    swapBtn.title = '交换出发站和到达站';
    swapBtn.textContent = '⇄';
    const toField = createStationField({
        label: '到达',
        value: M.to,
        placeholder: '到达站',
        onChange: (value) => {
            M.to = value;
        },
    });
    group.appendChild(fromField.field);
    group.appendChild(swapBtn);
    group.appendChild(toField.field);
    querybar.appendChild(group);
    M.fromPicker = fromField.picker;
    M.toPicker = toField.picker;
    swapBtn.addEventListener('click', () => {
        const from = M.fromPicker.getValue();
        const to = M.toPicker.getValue();
        M.fromPicker.setValue(to, { silent: true });
        M.toPicker.setValue(from, { silent: true });
        M.from = to;
        M.to = from;
    });

    const queryBtn = document.createElement('button');
    queryBtn.type = 'button';
    queryBtn.className = 'primary-btn';
    queryBtn.textContent = '查询多次中转';
    queryBtn.addEventListener('click', () => {
        commitMinTransfer(M.minInput?.value ?? M.minTransfer, {
            normalizeInput: true,
            requery: false,
        });
        void runQuery();
    });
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

    favRouteBtn.addEventListener('click', async () => {
        const from = M.fromPicker.getValue();
        const to = M.toPicker.getValue();
        if (!from || !to) {
            toast('请先选择出发站和到达站', 'error');
            return;
        }
        if (from.code === to.code) {
            toast('出发站和到达站不能相同', 'error');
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
            M.fromPicker.setValue(route.from);
            M.toPicker.setValue(route.to);
            M.from = route.from;
            M.to = route.to;
            M.date = M.dateInput.value || M.date;
            toast(`已填入收藏路线并查询：${route.from.name} → ${route.to.name}`, 'success', {
                timeout: 2500,
            });
            void runQuery();
        });
    });

    const filterbar = document.createElement('div');
    filterbar.className = 'filterbar';
    filterbar.innerHTML = `
      <div class="fgroup mt-wait-group" title="同站换乘：前序列车到达至后序列车出发的最短间隔；同车换乘不受此限制">
        <span class="lbl">换乘时间</span>
        <span class="time-range-label">≥</span>
        <input type="number" class="mt-wait-input" data-min-transfer min="0" max="600" step="1" value="${esc(M.minTransfer)}" aria-label="最低换乘时间（分钟）">
        <span class="time-range-label">分钟</span>
        <button type="button" class="tog" data-mt-min-reset title="恢复默认 20 分钟">默认20</button>
      </div>
      <div class="fgroup">
        <span class="lbl">筛选</span>
        <input type="text" class="text-input" data-mt-filter placeholder="车站 / 车次" value="${esc(M.filterText)}">
      </div>
      <div class="sortbar">
        <span class="station" data-mt-count></span>
        <button type="button" class="btn small" data-mt-export>导出 CSV</button>
        <span>排序</span>
        <select data-mt-sort>
          ${SORT_OPTIONS.map(
              ([value, label]) =>
                  `<option value="${esc(value)}" ${value === M.sort ? 'selected' : ''}>${esc(label)}</option>`
          ).join('')}
        </select>
      </div>`;
    rootEl.appendChild(filterbar);
    M.els.filterbar = filterbar;
    M.minInput = filterbar.querySelector('[data-min-transfer]');
    M.els.resultHost = document.createElement('div');
    M.els.status = document.createElement('div');
    M.els.status.className = 'statusbar';

    M.minInput.addEventListener('input', () => {
        if (M.minInput.value === '') return;
        const raw = Number(M.minInput.value);
        if (!Number.isFinite(raw)) return;
        const previous = M.minTransfer;
        const next = clampMinTransfer(raw, M.minTransfer);
        M.minTransfer = next;
        if (next > WARNING_THRESHOLD) M.warningClosed = false;
        else if (previous > WARNING_THRESHOLD && next <= WARNING_THRESHOLD) {
            M.warningClosed = false;
        }
        updateWarning();
        maybeScheduleRequery();
    });
    M.minInput.addEventListener('change', () => {
        commitMinTransfer(M.minInput.value, { normalizeInput: true, requery: true });
    });
    M.minInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            M.minInput.blur();
        }
    });
    filterbar.querySelector('[data-mt-min-reset]')?.addEventListener('click', () => {
        commitMinTransfer(DEFAULT_MIN_TRANSFER, { normalizeInput: true, requery: true });
    });
    const filterInput = filterbar.querySelector('[data-mt-filter]');
    filterInput.addEventListener('input', () => {
        M.filterText = filterInput.value || '';
        renderResult();
    });
    filterbar.querySelector('[data-mt-sort]').addEventListener('change', (e) => {
        M.sort = e.target.value || 'transfers-desc';
        renderResult();
    });
    filterbar.querySelector('[data-mt-export]')?.addEventListener('click', () => {
        void exportRoutes();
    });

    M.els.resultHost.addEventListener('click', (e) => {
        const toggle = e.target.closest('[data-mt-toggle]');
        if (!toggle) return;
        const key = toggle.dataset.mtToggle || '';
        if (!key) return;
        if (M.expanded.has(key)) M.expanded.delete(key);
        else M.expanded.add(key);
        renderResult();
    });
    rootEl.appendChild(M.els.resultHost);
    rootEl.appendChild(M.els.status);

    const warningEl = document.createElement('div');
    warningEl.className = 'side-warning';
    warningEl.hidden = true;
    warningEl.setAttribute('role', 'alert');
    warningEl.innerHTML = `<div class="sw-icon">!</div>
      <div class="sw-body"><strong>换乘时间较紧</strong><p data-mt-warning-text></p></div>
      <button type="button" class="sw-close" data-close-warning aria-label="关闭提示">×</button>`;
    warningEl.querySelector('[data-close-warning]').addEventListener('click', () => {
        M.warningClosed = true;
        warningEl.hidden = true;
    });
    rootEl.appendChild(warningEl);
    M.els.warning = warningEl;

    updateWarning();
    renderResult();
    renderStatus();
}

on('settings-changed', () => {
    if (rootEl && M.results && !M.loading) renderResult();
});
