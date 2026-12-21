import { api } from '../api.js';
import { on, refreshMonitors, state } from '../state.js';
import { StationPicker } from '../station-picker.js';
import {
    SEAT_ORDER,
    addDaysStr,
    confirmDialog,
    esc,
    fmtDateFull,
    fmtDateTime,
    money,
    openModal,
    parseTrainCodesInput,
    toast,
} from '../ui.js';

let rootEl = null;
let els = {};
let countEl = null;
let hitsCountEl = null;

function updateMonitorCounts() {
    const monitors = state.monitors || [];
    const active = monitors.filter((t) => t.enabled && !t.expired).length;
    if (countEl) {
        countEl.textContent = monitors.length ? `监控中 ${active} / 共 ${monitors.length} 条` : '';
    }
    if (hitsCountEl) {
        hitsCountEl.textContent = (state.monitorHits || []).length
            ? `共 ${state.monitorHits.length} 条`
            : '';
    }
}

const TRIGGER_DEFS = [
    { key: 'available', label: '指定席别出现余票', hint: '从无票或有票状态变化为有票时提醒' },
    { key: 'noneToAvailable', label: '无票变有票', hint: '指定席别从“无票”变为“有票”时提醒（放票/退票）' },
    { key: 'waitlist', label: '出现候补', hint: '指定席别变为“候补”状态时提醒' },
];

function seatOptionsHtml(selectedSeats) {
    const selected = new Set(selectedSeats && selectedSeats.length ? selectedSeats : ['二等座']);
    const names = SEAT_ORDER.filter((n) => n && n !== '其他');
    return names
        .map(
            (name) =>
                `<label><input type="checkbox" data-seat value="${esc(name)}" ${selected.has(name) ? 'checked' : ''}>${esc(name)}</label>`
        )
        .join('');
}

export function createMonitorForm(prefill = {}) {
    const el = document.createElement('div');
    el.className = 'monitor-form';
    const today = state.today;
    const maxDate = addDaysStr(today, 14);
    const date = prefill.date && prefill.date >= today ? prefill.date : today;
    const defaultTriggers = { available: true, noneToAvailable: true, waitlist: true, ...(prefill.triggers || {}) };
    el.innerHTML = `
      <div class="form-grid">
        <div class="form-row"><label class="f-label">出发站</label><div data-slot="from"></div></div>
        <div class="form-row"><label class="f-label">到达站</label><div data-slot="to"></div></div>
        <div class="form-row"><label class="f-label">日期（监控当天，最多可提前 14 天）</label><input type="date" class="f-input" data-date min="${today}" max="${maxDate}" value="${esc(date)}"></div>
        <div class="form-row"><label class="f-label">指定车次（可选，多个用逗号分隔）</label><input type="text" class="f-input code-input" data-trains placeholder="如 G1,G5；留空 = 该线路全部车次" value="${esc((prefill.trainCodes || []).join(','))}"></div>
        <div class="form-row full"><label class="f-label">监控席别（不勾选表示任意席别）</label><div class="checkrow" data-seats>${seatOptionsHtml(prefill.seats)}</div></div>
        <div class="form-row full"><label class="f-label">触发条件（可多选）</label><div class="checkrow">
          ${TRIGGER_DEFS.map((t) => `<label title="${esc(t.hint)}"><input type="checkbox" data-trigger="${t.key}" ${defaultTriggers[t.key] ? 'checked' : ''}>${esc(t.label)}</label>`).join('')}
        </div>
        <div class="f-hint">首次添加时会静默记录一次当前余票作为基线，之后出现变化才提醒；监控日期过期后自动停用。</div>
        </div>
      </div>`;
    const fromHolder = el.querySelector('[data-slot="from"]');
    const toHolder = el.querySelector('[data-slot="to"]');
    const fromPicker = new StationPicker({
        value: prefill.from || null,
        placeholder: '出发站',
        ariaLabel: '出发站',
    });
    const toPicker = new StationPicker({
        value: prefill.to || null,
        placeholder: '到达站',
        ariaLabel: '到达站',
    });
    const fromWrap = document.createElement('div');
    fromWrap.className = 'qfield';
    fromWrap.appendChild(fromPicker.el);
    fromHolder.appendChild(fromWrap);
    const toWrap = document.createElement('div');
    toWrap.className = 'qfield';
    toWrap.appendChild(toPicker.el);
    toHolder.appendChild(toWrap);

    const getValues = () => {
        const seats = Array.from(el.querySelectorAll('[data-seat]:checked')).map((x) => x.value);
        const triggers = {
            available: el.querySelector('[data-trigger="available"]').checked,
            noneToAvailable: el.querySelector('[data-trigger="noneToAvailable"]').checked,
            waitlist: el.querySelector('[data-trigger="waitlist"]').checked,
        };
        return {
            from: fromPicker.getValue(),
            to: toPicker.getValue(),
            date: el.querySelector('[data-date]').value,
            trainCodes: parseTrainCodesInput(el.querySelector('[data-trains]').value),
            seats,
            triggers,
        };
    };

    const validate = () => {
        const v = getValues();
        if (!v.from || !v.to) return { error: '请先选择出发站和到达站' };
        if (v.from.code === v.to.code) return { error: '出发站和到达站不能相同' };
        if (!v.date || v.date < today) return { error: '监控日期不能早于今天' };
        if (!v.triggers.available && !v.triggers.noneToAvailable && !v.triggers.waitlist) {
            return { error: '请至少选择一个触发条件' };
        }
        return { values: v };
    };

    return { el, getValues, validate };
}

export function openMonitorModal(prefill = {}) {
    const form = createMonitorForm(prefill);
    const modalHandle = openModal({
        title: '新建余票监控',
        wide: true,
        bodyHtml: `<div class="infobar"><span class="ico">i</span><div class="grow">监控任务会保存到本地并在重启后继续；页面打开时页内提醒，关闭页面后由托盘程序发 Windows 系统通知。</div></div><div data-modal-form></div>`,
        footerHtml: `<button type="button" class="btn" data-cancel>取消</button><button type="button" class="primary-btn" data-create>添加监控</button>`,
        onMount({ modal, close }) {
            modal.querySelector('[data-modal-form]').appendChild(form.el);
            const createBtn = modal.querySelector('[data-create]');
            const cancelBtn = modal.querySelector('[data-cancel]');
            cancelBtn.addEventListener('click', close);
            createBtn.addEventListener('click', async () => {
                const check = form.validate();
                if (check.error) {
                    toast(check.error, 'error');
                    return;
                }
                createBtn.disabled = true;
                createBtn.textContent = '添加中…';
                try {
                    const data = await api('/api/monitors', { method: 'POST', body: check.values });
                    state.monitors = data.monitors || state.monitors;
                    state.monitorHits = data.monitorHits || state.monitorHits;
                    close();
                    toast(
                        data.task?.lastError
                            ? `监控已创建，但首次检查失败：${data.task.lastError}`
                            : '监控已创建，已静默记录当前余票状态作为基线',
                        data.task?.lastError ? 'warn' : 'success'
                    );
                    onMonitorsChanged();
                } catch (error) {
                    toast(error.message, 'error');
                    createBtn.disabled = false;
                    createBtn.textContent = '添加监控';
                }
            });
        },
    });
    return modalHandle;
}

function triggerTagsHtml(triggers) {
    const list = [];
    if (triggers?.available) list.push('有票');
    if (triggers?.noneToAvailable) list.push('无票→有票');
    if (triggers?.waitlist) list.push('候补');
    return list.map((x) => `<span class="tg">${esc(x)}</span>`).join('');
}

function renderMonitorList() {
    const box = els.monitors;
    if (!box) return;
    const monitors = state.monitors || [];
    if (!monitors.length) {
        box.innerHTML = `<div class="empty">还没有监控任务。在上方选择路线、日期和触发条件，添加第一条监控。</div>`;
        return;
    }
    const rows = monitors
        .map((task) => {
            const statusTag = task.expired
                ? '<span class="tg red">已过期</span>'
                : task.enabled
                  ? '<span class="tg green">监控中</span>'
                  : '<span class="tg gray">已暂停</span>';
            const lastInfo = task.lastError
                ? `<span style="color:var(--red)">${esc(task.lastError)}</span>`
                : task.lastSummary
                  ? esc(task.lastSummary)
                  : '尚未检查';
            const lastTime = task.lastCheckedAt ? fmtDateTime(task.lastCheckedAt) : '--';
            return `<tr class="data-row">
                <td><div class="code" style="font-size:13px">${esc(task.from.name)} → ${esc(task.to.name)}</div><div class="station">${esc(task.date)}</div></td>
                <td>${task.trainCodes?.length ? `<span class="code" style="font-size:12.5px">${esc(task.trainCodes.join(', '))}</span>` : '<span class="station">全部车次</span>'}</td>
                <td>${task.seats?.length ? esc(task.seats.join(' / ')) : '<span class="station">任意席别</span>'}</td>
                <td><div class="tags">${triggerTagsHtml(task.triggers)}</div></td>
                <td>${statusTag}<div class="station" style="white-space:normal;max-width:260px">${lastInfo}</div><div class="station">最近检查：${lastTime}</div></td>
                <td>${task.hitCount || 0}</td>
                <td class="ops">
                  <button data-action="check" data-id="${esc(task.id)}">立即检查</button>
                  ${task.expired ? '' : `<button data-action="toggle" data-id="${esc(task.id)}">${task.enabled ? '暂停' : '恢复'}</button>`}
                  <button data-action="delete" data-id="${esc(task.id)}" style="color:var(--red)">删除</button>
                </td>
            </tr>`;
        })
        .join('');
    box.innerHTML = `<div class="tablebox flat"><table class="grid dense" style="min-width:900px">
        <thead><tr><th>监控路线 / 日期</th><th>车次范围</th><th>监控席别</th><th>触发条件</th><th>状态 / 最近检查</th><th>命中</th><th>操作</th></tr></thead>
        <tbody>${rows}</tbody>
    </table></div>`;
    updateMonitorCounts();
}

function renderHitsList() {
    const box = els.hits;
    if (!box) return;
    const hits = state.monitorHits || [];
    if (!hits.length) {
        box.innerHTML = `<div class="empty">暂无触发记录。监控命中后会在这里记录当时的情况。</div>`;
        return;
    }
    const rows = hits
        .map((hit) => {
            return `<tr class="data-row">
                <td class="station">${fmtDateTime(hit.createdAt)}</td>
                <td><span class="code" style="font-size:13px">${esc(hit.trainCode)}</span></td>
                <td>${esc(hit.seatName)} <span class="st ${hit.trigger === 'waitlist' ? 'hou' : 'ok'}">${esc(hit.statusText)}</span></td>
                <td>${money(hit.price)}</td>
                <td class="station">${esc(hit.from?.name)} → ${esc(hit.to?.name)} · ${esc(hit.date)}</td>
                <td><span class="tg ${hit.trigger === 'waitlist' ? 'red' : hit.trigger === 'noneToAvailable' ? 'gold' : 'green'}">${esc(hit.triggerLabel)}</span></td>
            </tr>`;
        })
        .join('');
    box.innerHTML = `<div class="tablebox flat" style="max-height:280px"><table class="grid dense" style="min-width:820px">
        <thead><tr><th>时间</th><th>车次</th><th>席别 / 余票</th><th>票价</th><th>路线 / 日期</th><th>触发条件</th></tr></thead>
        <tbody>${rows}</tbody>
    </table></div>`;
    updateMonitorCounts();
}

function onMonitorsChanged() {
    if (state.activeTab === 'monitor' && rootEl) {
        renderMonitorList();
        renderHitsList();
    }
}

export function render(container, context) {
    rootEl = container;
    rootEl.innerHTML = '';

    const info = document.createElement('div');
    info.className = 'infobar';
    info.innerHTML = `<span class="ico">i</span><div class="grow">自动监控每 <b>${state.settings.refreshIntervalSec}</b> 秒轮询一次（可在设置中调整）。页面打开时命中会在页内提醒、播放提示音、标题闪烁并高亮对应车次；关闭浏览器页面后服务仍在系统托盘运行，命中会发送 <b>Windows 系统通知 + 提示音</b>。</div>`;
    rootEl.appendChild(info);

    // 新建监控表单
    const addPanel = document.createElement('div');
    addPanel.className = 'panel';
    addPanel.innerHTML = `<div class="panel-head"><h3>新建监控 <span class="sub">可选择整条线路或指定车次</span></h3></div><div data-inline-form></div><div style="margin-top:10px;display:flex;align-items:center;gap:10px"><button type="button" class="primary-btn" data-add>添加监控</button><span class="sub" style="color:var(--muted);font-size:12px">首次添加会静默记录当前余票作为基线</span></div>`;
    const inlineForm = createMonitorForm({});
    addPanel.querySelector('[data-inline-form]').appendChild(inlineForm.el);
    const addBtn = addPanel.querySelector('[data-add]');
    addBtn.addEventListener('click', async () => {
        const check = inlineForm.validate();
        if (check.error) {
            toast(check.error, 'error');
            return;
        }
        addBtn.disabled = true;
        addBtn.textContent = '添加中…';
        try {
            const data = await api('/api/monitors', { method: 'POST', body: check.values });
            state.monitors = data.monitors || state.monitors;
            state.monitorHits = data.monitorHits || state.monitorHits;
            toast(
                data.task?.lastError
                    ? `监控已创建，但首次检查失败：${data.task.lastError}`
                    : '监控已创建，已静默记录当前余票状态作为基线',
                data.task?.lastError ? 'warn' : 'success'
            );
            onMonitorsChanged();
        } catch (error) {
            toast(error.message, 'error');
        } finally {
            addBtn.disabled = false;
            addBtn.textContent = '添加监控';
        }
    });
    rootEl.appendChild(addPanel);

    // 监控任务列表
    const listPanel = document.createElement('div');
    listPanel.className = 'panel';
    listPanel.innerHTML = `<div class="panel-head"><h3>监控任务 <span class="sub" data-count></span></h3><div><button type="button" class="btn small" data-refresh>刷新</button></div></div><div data-monitors></div>`;
    rootEl.appendChild(listPanel);
    els.monitors = listPanel.querySelector('[data-monitors]');
    countEl = listPanel.querySelector('[data-count]');
    listPanel.querySelector('[data-refresh]').addEventListener('click', async () => {
        await refreshMonitors();
        toast('监控任务已刷新', 'info', { timeout: 1500 });
    });
    els.monitors.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const id = btn.dataset.id;
        const task = state.monitors.find((t) => t.id === id);
        if (!task) return;
        const action = btn.dataset.action;
        if (action === 'delete') {
            const ok = await confirmDialog(
                `确定删除监控任务「${task.from.name} → ${task.to.name} ${task.date}」吗？该任务的触发记录也会一并删除。`,
                { title: '删除监控', okText: '删除', danger: true }
            );
            if (!ok) return;
            try {
                const data = await api(`/api/monitors/${encodeURIComponent(id)}`, { method: 'DELETE' });
                state.monitors = data.monitors || [];
                state.monitorHits = data.monitorHits || [];
                onMonitorsChanged();
                toast('监控已删除', 'success', { timeout: 1800 });
            } catch (error) {
                toast(error.message, 'error');
            }
            return;
        }
        if (action === 'toggle') {
            try {
                const data = await api(`/api/monitors/${encodeURIComponent(id)}`, {
                    method: 'PATCH',
                    body: { enabled: !task.enabled },
                });
                state.monitors = data.monitors || state.monitors;
                state.monitorHits = data.monitorHits || state.monitorHits;
                onMonitorsChanged();
                toast(task.enabled ? '监控已暂停' : '监控已恢复', 'info', { timeout: 1600 });
            } catch (error) {
                toast(error.message, 'error');
            }
            return;
        }
        if (action === 'check') {
            btn.disabled = true;
            btn.textContent = '检查中…';
            try {
                const data = await api(`/api/monitors/${encodeURIComponent(id)}/check`, { method: 'POST', body: {} });
                state.monitors = data.monitors || state.monitors;
                state.monitorHits = data.monitorHits || state.monitorHits;
                onMonitorsChanged();
                if (!data.hits || !data.hits.length) {
                    toast(
                        data.task?.lastError
                            ? `检查失败：${data.task.lastError}`
                            : '检查完成，暂无新的命中',
                        data.task?.lastError ? 'error' : 'info',
                        { timeout: 2200 }
                    );
                }
            } catch (error) {
                toast(error.message, 'error');
                btn.disabled = false;
                btn.textContent = '立即检查';
            }
        }
    });

    // 触发记录
    const hitsPanel = document.createElement('div');
    hitsPanel.className = 'panel';
    hitsPanel.innerHTML = `<div class="panel-head"><h3>触发记录 <span class="sub" data-hits-count></span></h3><button type="button" class="btn small danger" data-clear-hits>清空记录</button></div><div data-hits></div>`;
    rootEl.appendChild(hitsPanel);
    els.hits = hitsPanel.querySelector('[data-hits]');
    hitsCountEl = hitsPanel.querySelector('[data-hits-count]');
    hitsPanel.querySelector('[data-clear-hits]').addEventListener('click', async () => {
        if (!(state.monitorHits || []).length) {
            toast('暂无触发记录', 'info', { timeout: 1500 });
            return;
        }
        const ok = await confirmDialog('确定清空全部触发记录吗？', { title: '清空记录', okText: '清空', danger: true });
        if (!ok) return;
        try {
            await api('/api/monitors-hits', { method: 'DELETE' });
            state.monitorHits = [];
            renderHitsList();
            toast('触发记录已清空', 'success', { timeout: 1800 });
        } catch (error) {
            toast(error.message, 'error');
        }
    });

    renderMonitorList();
    renderHitsList();
    updateMonitorCounts();
}

on('monitors-updated', () => {
    onMonitorsChanged();
});
on('monitor-hit', () => {
    onMonitorsChanged();
});
