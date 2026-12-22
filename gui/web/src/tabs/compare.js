import { api } from '../api.js';
import { on, state } from '../state.js';
import { createStationField } from '../station-picker.js';
import {
    addDaysStr,
    downloadExportFile,
    esc,
    money,
    shortDateCN,
    toCsv,
    toast,
    weekdayCN,
} from '../ui.js';

let rootEl = null;
let ctx = null;

const C = {
    from: null,
    to: null,
    startDate: '',
    endDate: '',
    result: null,
    loading: false,
    error: null,
    expanded: false,
    fromPicker: null,
    toPicker: null,
    startInput: null,
    endInput: null,
    els: {},
};

function statusBadge(day) {
    if (day.status === 'available') return `<span class="st ok">有票</span>`;
    if (day.status === 'waitlist') return `<span class="st hou">候补</span>`;
    if (day.status === 'presale') return `<span class="st presale">未起售</span>`;
    if (day.status === 'error') return `<span class="st hou">查询失败</span>`;
    if (day.status === 'no_class') return `<span class="st no">无二等座</span>`;
    return `<span class="st no">${esc(day.statusText || '无票')}</span>`;
}

function buildChart(days) {
    const valid = days.filter((d) => d.price !== null && d.price !== undefined);
    if (!valid.length) {
        return `<div class="empty">所选日期范围内没有可用的二等座票价数据</div>`;
    }
    const width = 880;
    const height = 250;
    const pad = { left: 52, right: 24, top: 20, bottom: 46 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const prices = valid.map((d) => Number(d.price));
    const rawMin = Math.min(...prices);
    const rawMax = Math.max(...prices);
    const span = Math.max(1, rawMax - rawMin);
    const roughStep = span / 4;
    const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
    const candidates = [1, 2, 2.5, 5, 10];
    const step =
        magnitude * (candidates.find((c) => c * magnitude >= roughStep) || 10);
    const niceMin = Math.floor(rawMin / step) * step;
    const niceMax = Math.ceil(rawMax / step) * step;
    const minP = Math.max(0, niceMin);
    const maxP = niceMax > minP ? niceMax : minP + step;
    const n = days.length;
    const xOf = (idx) => pad.left + (n === 1 ? innerW / 2 : (innerW * idx) / (n - 1));
    const yOf = (price) => pad.top + innerH - ((price - minP) / (maxP - minP)) * innerH;
    const gridLines = Math.round((maxP - minP) / step);
    let grid = '';
    for (let i = 0; i <= gridLines; i++) {
        const val = minP + step * i;
        const y = yOf(val);
        grid += `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" stroke-width="1"/>
        <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="var(--muted)">¥${Number.isInteger(val) ? val : val.toFixed(1)}</text>`;
    }
    // 折线（缺失点断开）
    let path = '';
    let drawing = false;
    days.forEach((d, idx) => {
        if (d.price === null || d.price === undefined) {
            drawing = false;
            return;
        }
        const x = xOf(idx);
        const y = yOf(Number(d.price));
        path += `${drawing ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)} `;
        drawing = true;
    });
    const points = days
        .map((d, idx) => {
            const x = xOf(idx);
            const label = `${shortDateCN(d.date)} ${weekdayCN(d.date)}`;
            const rotate = n > 9 ? ` transform="rotate(-32 ${x.toFixed(1)} 218)"` : '';
            if (d.price === null || d.price === undefined) {
                return `<text x="${x.toFixed(1)}" y="218" text-anchor="${n > 9 ? 'end' : 'middle'}" font-size="11" fill="var(--muted)"${rotate}>${esc(shortDateCN(d.date))}</text>`;
            }
            const y = yOf(Number(d.price));
            const color =
                d.status === 'available'
                    ? 'var(--brand)'
                    : d.status === 'waitlist'
                      ? 'var(--amber)'
                      : 'var(--gray)';
            return `<g>
              <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="${color}" stroke="var(--surface)" stroke-width="1.5">
                <title>${esc(d.date)} ${esc(d.statusText)} ${money(d.price)} ${esc(d.priceTrain || '')}</title>
              </circle>
              <text x="${x.toFixed(1)}" y="${(y - 8).toFixed(1)}" text-anchor="middle" font-size="10.5" fill="var(--text)">${esc(money(d.price))}</text>
              <text x="${x.toFixed(1)}" y="218" text-anchor="${n > 9 ? 'end' : 'middle'}" font-size="11" fill="var(--muted)"${rotate}>${esc(label)}</text>
            </g>`;
        })
        .join('');
    return `<div class="chart-box">
        <div class="c-title">每日最低二等座票价<span>圆点颜色：蓝色=有票，橙色=候补，灰色=无票/参考价</span></div>
        <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="最低票价折线图">
          ${grid}
          <path d="${path}" fill="none" stroke="var(--brand)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
          ${points}
        </svg>
    </div>`;
}

function renderResult() {
    const box = C.els.result;
    if (!box) return;
    if (C.error) {
        box.innerHTML = `<div class="error-box">${esc(C.error)}</div>`;
        return;
    }
    if (C.loading) {
        box.innerHTML = `<div class="empty"><span class="spinner"></span> 正在按天查询 12306 二等座票价与余票，请稍候…</div>`;
        return;
    }
    if (!C.result) {
        box.innerHTML = `<div class="empty"><div class="big">选择路线与起止日期（最多 15 天）开始比价</div>会显示每天最低二等座票价、对应车次与余票状态，并绘制最低价折线图。</div>`;
        return;
    }
    const res = C.result;
    const days = res.days || [];
    const rows = days
        .map((day) => {
            const priceText = day.price ? money(day.price) : '--';
            const actionAvailable = day.status !== 'error';
            return `<tr class="data-row">
                <td><span class="code" style="font-size:13px">${esc(day.date)}</span></td>
                <td>${esc(weekdayCN(day.date))}</td>
                <td style="font-weight:700;font-variant-numeric:tabular-nums">${esc(priceText)}</td>
                <td>${esc(day.priceTrain || '--')}</td>
                <td>${statusBadge(day)}${day.error ? `<div class="station" style="white-space:normal;max-width:260px;color:var(--red)">${esc(day.error)}</div>` : ''}</td>
                <td>${day.trainCount}</td>
                <td class="ops">${actionAvailable ? `<button data-action="goto-day" data-date="${esc(day.date)}">查当日全部车次</button>` : ''}</td>
            </tr>`;
        })
        .join('');
    box.innerHTML = `${buildChart(days)}
      <div class="tablebox tall" style="max-height:calc(100vh - 330px)">
        <table class="grid ${state.settings.density === 'comfortable' ? 'comfortable' : 'dense'}" style="min-width:760px">
          <thead><tr><th>日期</th><th>星期</th><th>最低二等座价</th><th>对应车次</th><th>余票状态</th><th>车次数</th><th>操作</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="statusbar">
        <span>${esc(res.from?.name || '')} → ${esc(res.to?.name || '')} · ${esc(res.startDate)} 至 ${esc(res.endDate)}</span>
        <span>价格取当日有二等座车次的最低价（有票优先）</span>
        <div class="right"><span>导出：<button class="btn link" data-action="export-csv">CSV</button></span></div>
      </div>`;
    box.querySelector('[data-action="export-csv"]')?.addEventListener('click', async () => {
        const headers = ['日期', '星期', '最低二等座价', '对应车次', '余票状态', '车次数', '备注'];
        const csvRows = [headers];
        for (const day of days) {
            csvRows.push([
                day.date,
                weekdayCN(day.date),
                day.price ?? '',
                day.priceTrain || '',
                day.statusText || '',
                day.trainCount ?? 0,
                day.error || '',
            ]);
        }
        const filename = `12306_compare_${res.from?.name || ''}-${res.to?.name || ''}_${res.startDate}_${res.endDate}.csv`;
        await downloadExportFile({
            filename,
            content: toCsv(csvRows),
            mime: 'text/csv',
            ext: '.csv',
        });
        toast('比价数据已导出', 'success', { timeout: 1800 });
    });
    box.querySelectorAll('[data-action="goto-day"]').forEach((btn) => {
        btn.addEventListener('click', () => {
            if (!ctx || !res.from || !res.to) return;
            ctx.navigate('direct', {
                requery: {
                    from: { code: res.from.code, name: res.from.name },
                    to: { code: res.to.code, name: res.to.name },
                    date: btn.dataset.date,
                },
            });
        });
    });
}

function dateRangeDays(start, end) {
    const s = new Date(`${start}T00:00:00Z`).getTime();
    const e = new Date(`${end}T00:00:00Z`).getTime();
    return Math.round((e - s) / 86400000);
}

async function runQuery() {
    C.from = C.fromPicker.getValue();
    C.to = C.toPicker.getValue();
    C.startDate = C.startInput.value;
    C.endDate = C.endInput.value;
    if (!C.from || !C.to) {
        toast('请先选择出发站和到达站', 'error');
        return;
    }
    if (C.from.code === C.to.code) {
        toast('出发站和到达站不能相同', 'error');
        return;
    }
    if (!C.startDate || !C.endDate) {
        toast('请选择起止日期', 'error');
        return;
    }
    if (C.startDate < state.today) {
        toast('开始日期不能早于今天', 'error');
        return;
    }
    if (C.startDate > C.endDate) {
        toast('开始日期不能晚于结束日期', 'error');
        return;
    }
    if (dateRangeDays(C.startDate, C.endDate) + 1 > 15) {
        toast('一次最多对比 15 天', 'error');
        return;
    }
    C.loading = true;
    C.error = null;
    renderResult();
    try {
        const data = await api('/api/price-calendar', {
            method: 'POST',
            body: { from: C.from.code, to: C.to.code, startDate: C.startDate, endDate: C.endDate },
        });
        C.result = data;
        C.loading = false;
        renderResult();
    } catch (error) {
        C.loading = false;
        C.result = null;
        C.error = error.message;
        renderResult();
    }
}

export function render(container, context) {
    rootEl = container;
    ctx = context;
    rootEl.innerHTML = '';
    if (!C.startDate || C.startDate < state.today) C.startDate = state.today;
    if (!C.endDate || C.endDate < C.startDate) {
        C.endDate = addDaysStr(C.startDate, 6);
        const latest = addDaysStr(state.today, 14);
        if (C.endDate > latest) C.endDate = latest;
    }
    const maxDate = addDaysStr(state.today, 14);

    const querybar = document.createElement('div');
    querybar.className = 'querybar';
    const qgroup = document.createElement('div');
    qgroup.className = 'qgroup';
    const fromField = createStationField({
        label: '出发',
        value: C.from,
        placeholder: '出发站',
        onChange: (v) => {
            C.from = v;
        },
    });
    const toField = createStationField({
        label: '到达',
        value: C.to,
        placeholder: '到达站',
        onChange: (v) => {
            C.to = v;
        },
    });
    C.fromPicker = fromField.picker;
    C.toPicker = toField.picker;
    qgroup.appendChild(fromField.field);
    const swapBtn = document.createElement('button');
    swapBtn.type = 'button';
    swapBtn.className = 'swap';
    swapBtn.textContent = '⇄';
    swapBtn.title = '交换出发站和到达站';
    qgroup.appendChild(swapBtn);
    qgroup.appendChild(toField.field);
    querybar.appendChild(qgroup);

    const startField = document.createElement('div');
    startField.className = 'qfield date-field';
    startField.innerHTML = `<label>开始</label><input type="date" min="${state.today}" max="${maxDate}" value="${esc(C.startDate)}">`;
    C.startInput = startField.querySelector('input');
    querybar.appendChild(startField);

    const endField = document.createElement('div');
    endField.className = 'qfield date-field';
    endField.innerHTML = `<label>结束</label><input type="date" min="${state.today}" max="${maxDate}" value="${esc(C.endDate)}">`;
    C.endInput = endField.querySelector('input');
    querybar.appendChild(endField);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'primary-btn';
    btn.textContent = '开始比价';
    querybar.appendChild(btn);
    rootEl.appendChild(querybar);

    swapBtn.addEventListener('click', () => {
        const a = C.fromPicker.getValue();
        const b = C.toPicker.getValue();
        C.fromPicker.setValue(b, { silent: true });
        C.toPicker.setValue(a, { silent: true });
        C.from = b;
        C.to = a;
    });
    btn.addEventListener('click', () => void runQuery());

    const result = document.createElement('div');
    rootEl.appendChild(result);
    C.els.result = result;
    renderResult();
}

on('settings-changed', () => {
    if (rootEl && C.result) renderResult();
});
