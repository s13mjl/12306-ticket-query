import { api } from '../api.js';
import { saveSettings, state } from '../state.js';
import { createStationField } from '../station-picker.js';
import {
    confirmDialog,
    esc,
    fmtDateFull,
    saveTextFile,
    toast,
} from '../ui.js';

let rootEl = null;
let ctx = null;
let activeSection = 'routes';
let contentEl = null;
let tabsEl = null;
let importInput = null;
let formPicker = null;

function renderSubtabs() {
    if (!tabsEl) return;
    const counts = {
        routes: (state.favorites.routes || []).length,
        trains: (state.favorites.trains || []).length,
        stations: (state.favorites.stations || []).length,
        history: (state.history || []).length,
    };
    tabsEl.innerHTML = [
        ['routes', `收藏路线 (${counts.routes})`],
        ['trains', `收藏车次 (${counts.trains})`],
        ['stations', `收藏车站 (${counts.stations})`],
        ['history', `查询历史 (${counts.history})`],
    ]
        .map(
            ([key, label]) =>
                `<button type="button" data-section="${key}" class="${activeSection === key ? 'active' : ''}">${esc(label)}</button>`
        )
        .join('');
}

function renderRoutesSection(el) {
    el.innerHTML = `
      <div class="panel">
        <div class="panel-head"><h3>添加收藏路线 <span class="sub">收藏后可在任意时间一键重查今日余票</span></h3></div>
        <div class="querybar" style="margin-bottom:0;padding:4px 0;border:0;background:transparent">
          <div class="qgroup" data-route-form></div>
          <button type="button" class="primary-btn" data-add-route>添加收藏</button>
        </div>
      </div>
      <div class="panel"><div data-route-list></div></div>`;
    const holder = el.querySelector('[data-route-form]');
    const fromField = createStationField({ label: '出发', placeholder: '出发站' });
    const toField = createStationField({ label: '到达', placeholder: '到达站' });
    const swapBtn = document.createElement('button');
    swapBtn.type = 'button';
    swapBtn.className = 'swap';
    swapBtn.textContent = '⇄';
    holder.appendChild(fromField.field);
    holder.appendChild(swapBtn);
    holder.appendChild(toField.field);
    swapBtn.addEventListener('click', () => {
        const a = fromField.picker.getValue();
        const b = toField.picker.getValue();
        fromField.picker.setValue(b, { silent: true });
        toField.picker.setValue(a, { silent: true });
    });
    el.querySelector('[data-add-route]').addEventListener('click', async () => {
        const from = fromField.picker.getValue();
        const to = toField.picker.getValue();
        if (!from || !to) {
            toast('请先选择出发站和到达站', 'error');
            return;
        }
        try {
            const data = await api('/api/favorites/routes', { method: 'POST', body: { from, to } });
            state.favorites = data.favorites;
            renderSection();
            toast(`已收藏路线 ${from.name} → ${to.name}`, 'success', { timeout: 2000 });
        } catch (error) {
            toast(error.message, 'error');
        }
    });

    const list = el.querySelector('[data-route-list]');
    const routes = state.favorites.routes || [];
    if (!routes.length) {
        list.innerHTML = `<div class="empty">还没有收藏路线。在直达 / 中转 / 多次中转 / 时刻表「站站」页点击“收藏路线”，或在上方添加。</div>`;
        return;
    }
    list.innerHTML = `<div class="tablebox flat"><table class="grid ${state.settings.density === 'comfortable' ? 'comfortable' : 'dense'}" style="min-width:620px">
      <thead><tr><th>路线</th><th>添加时间</th><th>操作</th></tr></thead>
      <tbody>${routes
          .map(
              (r) => `<tr class="data-row">
                <td><span class="code" style="font-size:13px">${esc(r.from.name)} → ${esc(r.to.name)}</span></td>
                <td class="station">${fmtDateFull(r.createdAt)}</td>
                <td class="ops"><button data-action="route-requery" data-id="${esc(r.id)}">重查今日</button><button data-action="route-delete" data-id="${esc(r.id)}" style="color:var(--red)">删除</button></td>
              </tr>`
          )
          .join('')}</tbody>
    </table></div>`;
}

function renderTrainsSection(el) {
    const trains = state.favorites.trains || [];
    if (!trains.length) {
        el.innerHTML = `<div class="panel"><div class="empty">还没有收藏车次。可在直达余票结果中点击车次右侧的“收藏”，或在时刻表「车次」模式点击“收藏车次”添加。</div></div>`;
        return;
    }
    el.innerHTML = `<div class="panel"><div class="tablebox flat"><table class="grid ${state.settings.density === 'comfortable' ? 'comfortable' : 'dense'}" style="min-width:680px">
      <thead><tr><th>车次</th><th>区间</th><th>添加时间</th><th>操作</th></tr></thead>
      <tbody>${trains
          .map(
              (t) => `<tr class="data-row">
                <td><span class="code" style="font-size:14px">${esc(t.trainCode)}</span></td>
                <td>${t.from && t.to ? `${esc(t.from.name)} → ${esc(t.to.name)}` : '<span class="station">—</span>'}</td>
                <td class="station">${fmtDateFull(t.createdAt)}</td>
                <td class="ops"><button data-action="train-timetable" data-id="${esc(t.id)}">查时刻表</button>${t.from && t.to ? `<button data-action="train-requery" data-id="${esc(t.id)}">查今日余票</button>` : ''}<button data-action="train-delete" data-id="${esc(t.id)}" style="color:var(--red)">删除</button></td>
              </tr>`
          )
          .join('')}</tbody>
    </table></div></div>`;
}

function renderStationsSection(el) {
    const stations = state.favorites.stations || [];
    if (!stations.length) {
        el.innerHTML = `<div class="panel"><div class="empty">还没有收藏车站。在时刻表「车站」模式选择车站后点击“收藏车站”即可添加。</div></div>`;
        return;
    }
    el.innerHTML = `<div class="panel"><div class="tablebox flat"><table class="grid ${state.settings.density === 'comfortable' ? 'comfortable' : 'dense'}" style="min-width:560px">
      <thead><tr><th>车站</th><th>三字码</th><th>添加时间</th><th>操作</th></tr></thead>
      <tbody>${stations
          .map(
              (s) => `<tr class="data-row">
                <td><span class="code" style="font-size:13px">${esc(s.name)}</span></td>
                <td class="station mono">${esc(s.code)}</td>
                <td class="station">${fmtDateFull(s.createdAt)}</td>
                <td class="ops"><button data-action="station-timetable" data-id="${esc(s.id)}">查时刻表</button><button data-action="station-delete" data-id="${esc(s.id)}" style="color:var(--red)">删除</button></td>
              </tr>`
          )
          .join('')}</tbody>
    </table></div></div>`;
}

function historyMiddleNames(h) {
    const list = Array.isArray(h.middles) && h.middles.length ? h.middles : h.middle ? [h.middle] : [];
    return list.map((m) => m.name).filter(Boolean).join('、');
}

function renderHistorySection(el) {
    const settings = state.settings;
    el.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <h3>查询历史 <span class="sub">自动记录每次查询，重复路线+日期会合并为最新一条</span></h3>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <label class="station" style="display:inline-flex;align-items:center;gap:5px">最多保留
              <input type="number" class="f-input" id="history-limit-input" min="5" max="1000" value="${settings.historyLimit}" style="width:74px;padding:3px 6px">
              条
            </label>
            <button type="button" class="btn small" data-save-limit>保存上限</button>
            <button type="button" class="btn small danger" data-clear-history>清空历史</button>
          </div>
        </div>
        <div data-history-list></div>
      </div>`;
    el.querySelector('[data-save-limit]').addEventListener('click', async () => {
        const input = el.querySelector('#history-limit-input');
        const value = Number(input.value);
        if (!Number.isFinite(value) || value < 5 || value > 1000) {
            toast('历史上限应为 5–1000 之间的整数', 'error');
            return;
        }
        try {
            const saved = await saveSettings({ historyLimit: Math.round(value) });
            input.value = saved.historyLimit;
            renderSubtabs();
            renderSection();
            toast(`历史上限已设为 ${saved.historyLimit} 条`, 'success', { timeout: 2000 });
        } catch (error) {
            toast(error.message, 'error');
        }
    });
    el.querySelector('[data-clear-history]').addEventListener('click', async () => {
        if (!(state.history || []).length) {
            toast('暂无查询历史', 'info', { timeout: 1500 });
            return;
        }
        const ok = await confirmDialog('确定清空全部查询历史吗？此操作不可撤销。', {
            title: '清空查询历史',
            okText: '清空',
            danger: true,
        });
        if (!ok) return;
        try {
            const data = await api('/api/history', { method: 'DELETE' });
            state.history = data.history || [];
            renderSubtabs();
            renderSection();
            toast('查询历史已清空', 'success', { timeout: 1800 });
        } catch (error) {
            toast(error.message, 'error');
        }
    });
    const list = el.querySelector('[data-history-list]');
    const history = state.history || [];
    if (!history.length) {
        list.innerHTML = `<div class="empty">暂无查询历史。进行直达或中转查询后会自动记录在这里。</div>`;
        return;
    }
    list.innerHTML = `<div class="tablebox flat" style="max-height:calc(100vh - 330px)"><table class="grid ${state.settings.density === 'comfortable' ? 'comfortable' : 'dense'}" style="min-width:760px">
      <thead><tr><th>查询时间</th><th>类型</th><th>路线</th><th>日期</th><th>操作</th></tr></thead>
      <tbody>${history
          .map((h) => {
              const middleNames = historyMiddleNames(h);
              const route = `${h.from.name} → ${middleNames ? `${middleNames} → ` : ''}${h.to.name}`;
              return `<tr class="data-row">
                <td class="station">${fmtDateFull(h.createdAt)}</td>
                <td><span class="tg ${h.type === 'interline' ? 'gold' : ''}">${h.type === 'interline' ? '中转' : '直达'}</span></td>
                <td>${esc(route)}</td>
                <td>${esc(h.date)}</td>
                <td class="ops"><button data-action="history-requery" data-id="${esc(h.id)}">重查</button><button data-action="history-delete" data-id="${esc(h.id)}" style="color:var(--red)">删除</button></td>
              </tr>`;
          })
          .join('')}</tbody>
    </table></div>`;
}

function renderSection() {
    if (!contentEl) return;
    renderSubtabs();
    contentEl.innerHTML = '';
    const panel = document.createElement('div');
    contentEl.appendChild(panel);
    if (activeSection === 'routes') renderRoutesSection(panel);
    else if (activeSection === 'trains') renderTrainsSection(panel);
    else if (activeSection === 'stations') renderStationsSection(panel);
    else renderHistorySection(panel);

    panel.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const id = btn.dataset.id;
        const action = btn.dataset.action;
        try {
            if (action === 'route-requery') {
                const route = state.favorites.routes.find((r) => r.id === id);
                if (route) {
                    ctx.navigate('direct', {
                        requery: {
                            from: route.from,
                            to: route.to,
                            date: state.today,
                        },
                    });
                }
                return;
            }
            if (action === 'route-delete') {
                const ok = await confirmDialog('确定删除这条收藏路线吗？', {
                    title: '删除收藏路线',
                    okText: '删除',
                    danger: true,
                });
                if (!ok) return;
                const data = await api(`/api/favorites/routes/${encodeURIComponent(id)}`, {
                    method: 'DELETE',
                });
                state.favorites = data.favorites;
                renderSection();
                toast('收藏路线已删除', 'success', { timeout: 1600 });
                return;
            }
            if (action === 'train-requery') {
                const train = state.favorites.trains.find((t) => t.id === id);
                if (train?.from && train?.to) {
                    ctx.navigate('direct', {
                        requery: {
                            from: train.from,
                            to: train.to,
                            date: state.today,
                            keyword: train.trainCode,
                        },
                    });
                }
                return;
            }
            if (action === 'train-timetable') {
                const train = state.favorites.trains.find((t) => t.id === id);
                if (train) {
                    ctx.navigate('timetable', {
                        requery: {
                            mode: 'train',
                            trainCode: train.trainCode,
                            date: state.today,
                        },
                    });
                }
                return;
            }
            if (action === 'station-timetable') {
                const station = (state.favorites.stations || []).find((s) => s.id === id);
                if (station) {
                    ctx.navigate('timetable', {
                        requery: {
                            mode: 'station',
                            station: { code: station.code, name: station.name },
                            date: state.today,
                        },
                    });
                }
                return;
            }
            if (action === 'station-delete') {
                const ok = await confirmDialog('确定删除这条收藏车站吗？', {
                    title: '删除收藏车站',
                    okText: '删除',
                    danger: true,
                });
                if (!ok) return;
                const data = await api(`/api/favorites/stations/${encodeURIComponent(id)}`, {
                    method: 'DELETE',
                });
                state.favorites = data.favorites;
                renderSection();
                toast('收藏车站已删除', 'success', { timeout: 1600 });
                return;
            }
            if (action === 'train-delete') {
                const ok = await confirmDialog('确定删除这条收藏车次吗？', {
                    title: '删除收藏车次',
                    okText: '删除',
                    danger: true,
                });
                if (!ok) return;
                const data = await api(`/api/favorites/trains/${encodeURIComponent(id)}`, {
                    method: 'DELETE',
                });
                state.favorites = data.favorites;
                renderSection();
                toast('收藏车次已删除', 'success', { timeout: 1600 });
                return;
            }
            if (action === 'history-requery') {
                const item = state.history.find((h) => h.id === id);
                if (item) {
                    if (item.type === 'interline') {
                        const middles =
                            Array.isArray(item.middles) && item.middles.length
                                ? item.middles
                                : item.middle
                                  ? [item.middle]
                                  : [];
                        ctx.navigate('interline', {
                            requery: {
                                from: item.from,
                                to: item.to,
                                middle: item.middle || null,
                                middles,
                                date: item.date,
                            },
                        });
                    } else {
                        ctx.navigate('direct', {
                            requery: {
                                from: item.from,
                                to: item.to,
                                date: item.date,
                            },
                        });
                    }
                }
                return;
            }
            if (action === 'history-delete') {
                const data = await api(`/api/history/${encodeURIComponent(id)}`, {
                    method: 'DELETE',
                });
                state.history = data.history || [];
                renderSection();
                toast('历史记录已删除', 'success', { timeout: 1500 });
            }
        } catch (error) {
            toast(error.message, 'error');
        }
    });
}

async function exportBackup() {
    const payload = {
        version: 1,
        exportedAt: new Date().toISOString(),
        favorites: state.favorites,
        history: state.history,
    };
    const now = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const filename = `12306_backup_${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}.json`;
    const saved = await saveTextFile(
        filename,
        JSON.stringify(payload, null, 2),
        'application/json',
        [{ description: 'JSON 备份文件', accept: { 'application/json': ['.json'] } }]
    );
    if (saved) toast('收藏与历史备份已导出', 'success', { timeout: 2000 });
}

async function importBackupFile(file) {
    try {
        const text = await file.text();
        let parsed;
        try {
            parsed = JSON.parse(text);
        } catch {
            toast('备份文件不是有效的 JSON', 'error');
            return;
        }
        if (!parsed || (!parsed.favorites && !parsed.history)) {
            toast('备份文件缺少收藏或历史数据', 'error');
            return;
        }
        const data = await api('/api/data/import', {
            method: 'POST',
            body: { favorites: parsed.favorites, history: parsed.history },
        });
        state.favorites = data.favorites;
        state.history = data.history;
        renderSection();
        toast('备份已导入并与现有数据合并', 'success');
    } catch (error) {
        toast(`导入失败：${error.message}`, 'error');
    }
}

export function render(container, context) {
    rootEl = container;
    ctx = context;
    rootEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'panel';
    header.innerHTML = `
      <div class="panel-head" style="margin-bottom:6px">
        <h3>收藏与历史 <span class="sub">数据保存在本地 %APPDATA%\\12306-gui\\data.json</span></h3>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <button type="button" class="btn small" data-export-backup>导出备份 JSON</button>
          <button type="button" class="btn small" data-import-backup>导入备份 JSON</button>
          <input type="file" accept=".json,application/json" data-import-file hidden>
          <span class="station mono" title="${esc(state.dataDir)}">${esc(state.dataDir)}</span>
        </div>
      </div>
      <div class="subtabs" data-subtabs></div>
      <div data-content></div>`;
    rootEl.appendChild(header);
    tabsEl = header.querySelector('[data-subtabs]');
    contentEl = header.querySelector('[data-content]');
    importInput = header.querySelector('[data-import-file]');

    header.querySelector('[data-export-backup]').addEventListener('click', () => void exportBackup());
    header.querySelector('[data-import-backup]').addEventListener('click', () => importInput.click());
    importInput.addEventListener('change', () => {
        const file = importInput.files?.[0];
        importInput.value = '';
        if (file) void importBackupFile(file);
    });
    tabsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-section]');
        if (!btn) return;
        activeSection = btn.dataset.section;
        renderSection();
    });
    renderSection();
}
