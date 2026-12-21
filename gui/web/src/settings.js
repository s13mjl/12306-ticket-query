import { api } from './api.js';
import { saveSettings, state } from './state.js';
import { esc, fmtDateFull, openModal, toast } from './ui.js';

function sourceLabel(source) {
    if (source === 'network') return '已从 12306 更新';
    if (source === 'cache') return '本地缓存';
    return '程序内置';
}

export function openSettingsModal() {
    let stationRefreshBtn = null;
    let stationMetaEl = null;

    function stationMetaHtml() {
        const meta = state.stationsMeta || {};
        return `共 <b>${meta.count || 0}</b> 个车站 · 更新于 <b>${fmtDateFull(meta.updatedAt)}</b> · 来源：<b>${esc(sourceLabel(meta.source))}</b>`;
    }

    const modal = openModal({
        title: '设置',
        wide: true,
        bodyHtml: `
          <div class="form-grid">
            <div class="form-row">
              <label class="f-label">界面主题</label>
              <select data-setting="theme">
                <option value="light">浅色</option>
                <option value="dark">深色</option>
              </select>
            </div>
            <div class="form-row">
              <label class="f-label">表格密度</label>
              <select data-setting="density">
                <option value="compact">紧凑</option>
                <option value="comfortable">舒适</option>
              </select>
            </div>
            <div class="form-row">
              <label class="f-label">自动刷新间隔（秒）</label>
              <input type="number" class="f-input" data-setting="refreshIntervalSec" min="3" max="600" step="1">
              <div class="f-hint">同时作用于直达查询页自动刷新和自动监控轮询，范围 3–600 秒，默认 30 秒。</div>
            </div>
            <div class="form-row">
              <label class="f-label">查询历史保留条数</label>
              <input type="number" class="f-input" data-setting="historyLimit" min="5" max="1000" step="5">
              <div class="f-hint">范围 5–1000 条，默认 50 条；调小后多余的最旧记录会被立即裁掉。</div>
            </div>
            <div class="form-row full">
              <label class="toglabel"><input type="checkbox" data-setting="autoRefreshEnabled"> 查询结果页自动刷新（暂停 / 恢复也可在结果页状态栏操作）</label>
            </div>
          </div>

          <div class="divider"></div>
          <div class="panel" style="margin-bottom:10px">
            <div class="panel-head"><h3>车站数据</h3><button type="button" class="btn small" data-refresh-stations>立即更新车站数据</button></div>
            <div class="station" data-station-meta style="white-space:normal"></div>
            <div class="f-hint" style="margin-top:4px">内置 12306 车站表用于离线秒开；启动后每天后台自动尝试从 12306 拉取最新车站数据。更新失败时继续使用现有数据。</div>
          </div>

          <div class="panel" style="margin-bottom:10px">
            <div class="panel-head"><h3>系统通知</h3><button type="button" class="btn small" data-test-notify>发送测试通知</button></div>
            <div class="f-hint">关闭浏览器页面后，监控任务由系统托盘程序在后台继续轮询，命中时通过 Windows 系统通知（托盘气泡）+ 提示音提醒；页面打开时则使用页内提醒、提示音、标题闪烁和行高亮。</div>
          </div>

          <div class="panel" style="margin-bottom:0">
            <h3>运行信息</h3>
            <div class="kv">
              <div class="k">程序版本</div><div class="v">${esc(state.version || '0.1.0')}</div>
              <div class="k">数据目录</div><div class="v mono">${esc(state.dataDir)}</div>
              <div class="k">运行方式</div><div class="v">本地 Web 服务 + 浏览器界面（仅监听 127.0.0.1，随机端口，单实例）</div>
              <div class="k">本地时间</div><div class="v">${esc(state.today)}（Asia/Shanghai）</div>
            </div>
          </div>`,
        footerHtml: `<button type="button" class="btn" data-cancel>取消</button><button type="button" class="btn primary" data-save>保存设置</button>`,
        onMount({ modal: modalEl, close }) {
            const themeSel = modalEl.querySelector('[data-setting="theme"]');
            const densitySel = modalEl.querySelector('[data-setting="density"]');
            const intervalInput = modalEl.querySelector('[data-setting="refreshIntervalSec"]');
            const limitInput = modalEl.querySelector('[data-setting="historyLimit"]');
            const autoCb = modalEl.querySelector('[data-setting="autoRefreshEnabled"]');
            stationMetaEl = modalEl.querySelector('[data-station-meta]');
            stationRefreshBtn = modalEl.querySelector('[data-refresh-stations]');

            themeSel.value = state.settings.theme;
            densitySel.value = state.settings.density;
            intervalInput.value = state.settings.refreshIntervalSec;
            limitInput.value = state.settings.historyLimit;
            autoCb.checked = Boolean(state.settings.autoRefreshEnabled);
            stationMetaEl.innerHTML = stationMetaHtml();

            modalEl.querySelector('[data-cancel]').addEventListener('click', close);
            modalEl.querySelector('[data-save]').addEventListener('click', async () => {
                const interval = Number(intervalInput.value);
                const limit = Number(limitInput.value);
                if (!Number.isFinite(interval) || interval < 3 || interval > 600) {
                    toast('自动刷新间隔应为 3–600 秒', 'error');
                    return;
                }
                if (!Number.isFinite(limit) || limit < 5 || limit > 1000) {
                    toast('历史保留条数应为 5–1000 条', 'error');
                    return;
                }
                try {
                    // 主题即时预览
                    const prevTheme = state.settings.theme;
                    document.documentElement.setAttribute('data-theme', themeSel.value);
                    await saveSettings({
                        theme: themeSel.value,
                        density: densitySel.value,
                        refreshIntervalSec: Math.round(interval),
                        historyLimit: Math.round(limit),
                        autoRefreshEnabled: autoCb.checked,
                    });
                    close();
                    toast('设置已保存', 'success', { timeout: 2000 });
                } catch (error) {
                    document.documentElement.setAttribute('data-theme', prevTheme);
                    toast(error.message, 'error');
                }
            });

            stationRefreshBtn.addEventListener('click', async () => {
                stationRefreshBtn.disabled = true;
                stationRefreshBtn.innerHTML = '<span class="spinner"></span>更新中…';
                try {
                    const meta = await api('/api/stations/refresh', { method: 'POST' });
                    state.stationsMeta = meta;
                    stationMetaEl.innerHTML = stationMetaHtml();
                    toast(`车站数据已更新（${meta.count} 个车站）`, 'success', { timeout: 2500 });
                } catch (error) {
                    toast(`更新失败：${error.message}`, 'error');
                } finally {
                    stationRefreshBtn.disabled = false;
                    stationRefreshBtn.textContent = '立即更新车站数据';
                }
            });

            modalEl.querySelector('[data-test-notify]').addEventListener('click', async () => {
                try {
                    await api('/api/notify-test', { method: 'POST' });
                    toast('测试通知已发送：通过托盘外壳运行时会在桌面右下角弹出 Windows 通知并播放提示音；直接以 Node 运行服务时无托盘通知。', 'info', { timeout: 5000 });
                } catch (error) {
                    toast(error.message, 'error');
                }
            });
        },
    });
    return modal;
}
