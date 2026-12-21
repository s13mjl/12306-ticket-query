import { api } from '../api.js';
import { on, state } from '../state.js';
import { downloadExportFile, esc, fmtTime, saveTextFile, toCsv, toast } from '../ui.js';

let rootEl = null;
const T = {
    trainCode: '',
    date: '',
    result: null,
    loading: false,
    error: null,
    lastUpdated: 0,
    inputEl: null,
    dateInput: null,
    els: {},
};

function displayTime(v) {
    if (!v || v === '----' || v === '--') return '--';
    return v;
}

function renderResult() {
    const box = T.els.result;
    if (!box) return;
    if (T.error) {
        box.innerHTML = `<div class="error-box">${esc(T.error)}</div>`;
        return;
    }
    if (T.loading) {
        box.innerHTML = `<div class="panel"><div class="empty"><span class="spinner"></span> 正在查询 ${esc(T.trainCode)} 经停站…</div></div>`;
        return;
    }
    if (!T.result) {
        box.innerHTML = `<div class="empty"><div class="big">输入车次号和日期查看经停站时刻表</div>例如查询 G1 在今天的沿途停靠站、到发时间与运行历时。</div>`;
        return;
    }
    const res = T.result;
    const stations = res.stations || [];
    const first = stations[0] || {};
    const pills = [
        first.train_class_name ? `<span class="meta-pill">${esc(first.train_class_name)}</span>` : '',
        first.service_type !== undefined
            ? `<span class="meta-pill">${first.service_type === '0' ? '无空调' : '有空调'}</span>`
            : '',
        res.fromStation ? `<span class="meta-pill">${esc(res.fromStation)} 始发</span>` : '',
        res.toStation ? `<span class="meta-pill">${esc(res.toStation)} 终到</span>` : '',
        `<span class="meta-pill">共 ${stations.length} 站</span>`,
    ]
        .filter(Boolean)
        .join('');
    const rows = stations
        .map((stop, idx) => {
            return `<tr class="data-row">
                <td>${idx + 1}</td>
                <td><span class="code" style="font-size:13px">${esc(stop.station_name)}</span></td>
                <td>${esc(stop.station_train_code)}</td>
                <td>${idx === 0 ? '<span class="station">始发</span>' : esc(displayTime(stop.arrive_time))}</td>
                <td>${idx === stations.length - 1 ? '<span class="station">终到</span>' : esc(displayTime(stop.start_time))}</td>
                <td>${esc(stop.lishi || '--')}</td>
                <td>${esc(stop.arrive_day_str || '--')}</td>
            </tr>`;
        })
        .join('');
    box.innerHTML = `<div class="panel">
      <div class="panel-head">
        <div class="stop-header">
          <span class="code">${esc(res.trainCode || T.trainCode)} 次列车</span>
          <div class="meta-pills">${pills}</div>
        </div>
        <button type="button" class="btn small" data-export-stops>导出 CSV</button>
      </div>
      <div class="tablebox flat" style="max-height:calc(100vh - 300px)">
        <table class="grid ${state.settings.density === 'comfortable' ? 'comfortable' : 'dense'}" style="min-width:680px">
          <thead><tr><th>站序</th><th>车站</th><th>车次</th><th>到达时间</th><th>出发时间</th><th>运行历时</th><th>到达日</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="statusbar"><span>查询日期：${esc(res.date)}</span><span>数据更新于 ${fmtTime(T.lastUpdated)}</span></div>
    </div>`;
    box.querySelector('[data-export-stops]')?.addEventListener('click', async () => {
        const headers = ['站序', '车站', '车次', '到达时间', '出发时间', '运行历时', '到达日'];
        const csvRows = [headers];
        stations.forEach((stop, idx) => {
            csvRows.push([
                idx + 1,
                stop.station_name,
                stop.station_train_code,
                idx === 0 ? '始发' : displayTime(stop.arrive_time),
                idx === stations.length - 1 ? '终到' : displayTime(stop.start_time),
                stop.lishi || '',
                stop.arrive_day_str || '',
            ]);
        });
        const content = toCsv(csvRows);
        const filename = `12306_stops_${res.trainCode || T.trainCode}_${res.date}.csv`;
        await downloadExportFile({ filename, content, mime: 'text/csv', ext: '.csv' });
        toast('经停时刻表已导出', 'success', { timeout: 1800 });
    });
}

async function runQuery() {
    const trainCode = (T.inputEl.value || '').trim().toUpperCase();
    const date = T.dateInput.value;
    T.trainCode = trainCode;
    T.date = date;
    if (!trainCode) {
        toast('请输入车次号，例如 G1', 'error');
        return;
    }
    if (!date) {
        toast('请选择日期', 'error');
        return;
    }
    T.loading = true;
    T.error = null;
    T.result = null;
    renderResult();
    try {
        const data = await api('/api/route-stations', { method: 'POST', body: { trainCode, date } });
        T.result = data;
        T.lastUpdated = Date.now();
        T.loading = false;
        renderResult();
    } catch (error) {
        T.loading = false;
        T.error = error.message;
        renderResult();
    }
}

export function render(container, context) {
    rootEl = container;
    rootEl.innerHTML = '';
    if (!T.date || T.date < state.today) T.date = state.today;
    const querybar = document.createElement('div');
    querybar.className = 'querybar';
    querybar.innerHTML = `
      <div class="qfield" style="flex:0 0 220px"><label>车次号</label><input type="text" class="code-input" placeholder="例如 G1 / D701" value="${esc(T.trainCode)}"></div>
      <div class="qfield date-field"><label>日期</label><input type="date" min="${state.today}" value="${esc(T.date)}"></div>
      <button type="button" class="primary-btn">查询经停</button>
      <span class="station" style="color:var(--muted)">车次号不区分大小写，支持 X / G / T / K / D / C / S / Z / N / V / Y 等</span>`;
    T.inputEl = querybar.querySelector('input[type="text"]');
    T.dateInput = querybar.querySelector('input[type="date"]');
    const btn = querybar.querySelector('.primary-btn');
    btn.addEventListener('click', () => void runQuery());
    T.inputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') void runQuery();
    });
    T.dateInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') void runQuery();
    });
    rootEl.appendChild(querybar);

    const result = document.createElement('div');
    rootEl.appendChild(result);
    T.els.result = result;
    renderResult();
}

on('settings-changed', () => {
    if (rootEl && T.result) renderResult();
});
