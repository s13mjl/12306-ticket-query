import { api } from '../api.js';
import { on, state } from '../state.js';
import { createStationField } from '../station-picker.js';
import { esc, fmtTime, toast } from '../ui.js';

let rootEl = null;
let querySeq = 0;

const S = {
    station: null,
    result: null,
    loading: false,
    error: null,
    picker: null,
    btn: null,
    els: {},
};

// 快捷查询使用自己收藏的车站
function renderQuickBar() {
    const bar = S.els.quick;
    if (!bar) return;
    const stations = (state.favorites?.stations || []).filter((s) => s && s.name);
    if (!stations.length) {
        bar.innerHTML = `<div class="fgroup"><span class="lbl">快捷查询</span><span class="station">暂无收藏车站，可在「时刻表 → 车站」查询后点「收藏车站」添加</span></div>`;
        return;
    }
    bar.innerHTML = `<div class="fgroup"><span class="lbl">快捷查询</span>${stations
        .map(
            (s) =>
                `<button type="button" class="tog" data-quick-code="${esc(s.code || '')}" data-quick-name="${esc(
                    s.name
                )}" title="查询 ${esc(s.name)} 起售时间${s.code ? `（${esc(s.code)}）` : ''}">${esc(s.name)}</button>`
        )
        .join('')}</div>`;
}

function renderResult() {
    const box = S.els.result;
    if (!box) return;
    if (S.loading) {
        box.innerHTML = `<div class="empty"><span class="spinner"></span> 正在查询 12306 车站起售时间…</div>`;
        return;
    }
    if (S.error) {
        box.innerHTML = `<div class="error-box">${esc(S.error)}</div>`;
        return;
    }
    if (!S.result) {
        box.innerHTML = `<div class="empty"><div class="big">输入车站或城市查询每日起售时间</div>起售时间因车站而异，例如北京南 12:45、上海虹桥 13:45、广州南 10:15。支持中文、拼音、首字母与三字码。</div>`;
        return;
    }
    const res = S.result;
    const stations = res.stations || [];
    const target =
        stations.find((item) => item.isTarget) || {
            code: res.station?.code || '',
            name: res.station?.name || '',
            saleTime: '',
            isTarget: true,
        };
    const city = res.city || res.station?.city || '';
    const heroTime = target.saleTime
        ? `<div class="sale-hero-time"><strong>${esc(target.saleTime)}</strong><span>起售</span></div>`
        : `<div class="sale-hero-time none"><strong>暂无起售时间</strong></div>`;
    const rows = stations
        .map(
            (item) => `<tr class="data-row ${item.isTarget ? 'selected' : ''}">
                <td><span class="code" style="font-size:13px">${esc(item.name)}</span>${
                    item.isTarget ? ' <span class="tg">当前</span>' : ''
                }</td>
                <td><span class="station">${esc(item.code)}</span></td>
                <td><span class="sale-time-text${item.saleTime ? '' : ' none'}">${
                    item.saleTime ? esc(item.saleTime) : '暂无数据'
                }</span></td>
            </tr>`
        )
        .join('');
    const cityTitle = city ? `${city}各车站起售时间` : '同城车站起售时间';
    box.innerHTML = `<div class="sale-hero">
        <div class="sale-hero-main">
          <div class="sale-hero-title">${esc(target.name)}站${
              city ? `<span class="tg">${esc(city)}</span>` : ''
          }<span class="station">${esc(target.code)}</span></div>
          <div class="station">起售时间每日固定，节假日或临时调图可能调整，请以 12306 公告为准。</div>
        </div>
        ${heroTime}
      </div>
      ${
          stations.length > 1
              ? `<div class="panel-head" style="margin:2px 2px 6px">
          <h3 style="margin:0;font-size:13px">${esc(cityTitle)} <span class="sub">共 ${stations.length} 个车站，按起售时间排序</span></h3>
        </div>
        <div class="tablebox tall">
          <table class="grid sale-table ${
              state.settings.density === 'comfortable' ? 'comfortable' : 'dense'
          }">
            <thead><tr><th>车站</th><th>三字码</th><th>起售时间</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`
              : ''
      }
      <div class="statusbar">
        <span>查询日期：${esc(res.today || state.today || '')}</span>
        <span>12306 官方起售时间 · 数据更新于 ${esc(fmtTime(res.updatedAt))}</span>
        <div class="right"><span>查票请切换到「直达余票」或「中转查询」</span></div>
      </div>`;
}

async function runQuery() {
    if (!rootEl) return;
    const picked = S.picker?.getValue();
    const rawInput = (S.picker?.input?.value || '').trim();
    const query = picked?.code || rawInput;
    if (!query) {
        toast('请先选择或输入车站', 'error');
        S.picker?.focus();
        return;
    }
    const seq = ++querySeq;
    S.loading = true;
    S.error = null;
    renderResult();
    if (S.btn) S.btn.disabled = true;
    try {
        const data = await api('/api/sale-times', {
            method: 'POST',
            body: { station: query },
        });
        if (seq !== querySeq) return;
        S.result = data;
        S.station = data.station ? { code: data.station.code, name: data.station.name } : null;
        if (S.station) S.picker?.setValue(S.station, { silent: true });
        S.loading = false;
        renderResult();
    } catch (error) {
        if (seq !== querySeq) return;
        S.loading = false;
        S.result = null;
        S.error = error.message;
        renderResult();
    } finally {
        if (seq === querySeq && S.btn) S.btn.disabled = false;
    }
}

export function render(container, context) {
    rootEl = container;
    rootEl.innerHTML = '';
    const querybar = document.createElement('div');
    querybar.className = 'querybar';

    const stationField = createStationField({
        label: '车站',
        value: S.station,
        placeholder: '车站 / 城市 / 拼音 / 三字码，例如 北京南 / 深圳',
        onChange: (value) => {
            S.station = value;
        },
    });
    stationField.field.style.flex = '1 1 360px';
    S.picker = stationField.picker;
    querybar.appendChild(stationField.field);

    const queryBtn = document.createElement('button');
    queryBtn.type = 'button';
    queryBtn.className = 'primary-btn';
    queryBtn.textContent = '查询起售时间';
    querybar.appendChild(queryBtn);
    S.btn = queryBtn;
    queryBtn.addEventListener('click', () => void runQuery());
    S.picker.input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        // 下拉列表打开时由车站选择器先选中当前项，这里延迟到本轮事件结束后再查询
        setTimeout(() => void runQuery(), 0);
    });
    rootEl.appendChild(querybar);

    const quickBar = document.createElement('div');
    quickBar.className = 'filterbar';
    quickBar.innerHTML = '';
    S.els.quick = quickBar;
    quickBar.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-quick-code], [data-quick-name]');
        if (!btn) return;
        const code = String(btn.dataset.quickCode || '').trim();
        const name = String(btn.dataset.quickName || '').trim();
        if (!name && !code) return;
        if (code && name) {
            const ref = { code, name };
            S.picker.setValue(ref, { silent: true });
            S.station = ref;
        } else {
            S.picker.setValue(null, { silent: true });
            S.picker.input.value = name || code;
            S.station = null;
        }
        void runQuery();
    });
    rootEl.appendChild(quickBar);
    renderQuickBar();

    const result = document.createElement('div');
    rootEl.appendChild(result);
    S.els.result = result;
    renderResult();
    if (context?.params?.requery) void runQuery();
}

on('settings-changed', () => {
    if (rootEl && S.result && !S.loading) renderResult();
});
