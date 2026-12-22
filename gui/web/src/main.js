import { APP_TOKEN, api } from './api.js';
import { emit, on, refreshMonitors, saveSettings, state } from './state.js';
import { openSettingsModal } from './settings.js';
import { closeActiveTimePicker } from './time-picker.js';
import { closeActiveRouteFavoritesMenu } from './route-favorites.js';
import {
    esc,
    playBeep,
    startTitleBlink,
    stopTitleBlink,
    toast,
} from './ui.js';
import * as directTab from './tabs/direct.js';
import * as interlineTab from './tabs/interline.js';
import * as stopsTab from './tabs/stops.js';
import * as compareTab from './tabs/compare.js';
import * as monitorTab from './tabs/monitor.js';
import * as favoritesTab from './tabs/favorites.js';
import * as timetableTab from './tabs/timetable.js';
import * as multiTab from './tabs/multi.js';
import * as saletimeTab from './tabs/saletime.js';

const TABS = {
    direct: directTab,
    interline: interlineTab,
    stops: stopsTab,
    compare: compareTab,
    monitor: monitorTab,
    favorites: favoritesTab,
    timetable: timetableTab,
    multi: multiTab,
    saletime: saletimeTab,
};

const view = document.getElementById('view');
const navEl = document.getElementById('main-tabs');
const monitorBadge = document.getElementById('monitor-badge');
const themeToggleBtn = document.getElementById('theme-toggle');
const settingsBtn = document.getElementById('settings-btn');
const connStatus = document.getElementById('conn-status');

let currentTab = 'direct';

function applyTheme() {
    const theme = state.settings.theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', theme);
    if (themeToggleBtn) {
        themeToggleBtn.textContent = theme === 'dark' ? '浅色模式' : '深色模式';
    }
}

function updateNavBadge() {
    if (!monitorBadge) return;
    const active = (state.monitors || []).filter((t) => t.enabled && !t.expired).length;
    if (active > 0) {
        monitorBadge.hidden = false;
        monitorBadge.textContent = active > 99 ? '99+' : String(active);
        monitorBadge.title = `${active} 个监控任务运行中`;
    } else {
        monitorBadge.hidden = true;
        monitorBadge.textContent = '';
    }
}

function updateConn(ok) {
    if (!connStatus) return;
    connStatus.innerHTML = ok
        ? '<i class="ok"></i>本地服务'
        : '<i class="bad"></i>连接中断，重连中…';
}

function switchTab(tab, params = {}, options = {}) {
    if (!TABS[tab]) tab = 'direct';
    if (tab === currentTab && !params?.requery && !params?.force) {
        return;
    }
    currentTab = tab;
    state.activeTab = tab;
    if (!options.fromHistory) {
        try {
            const historyState = { __ticketTab: tab };
            if (options.replaceHistory || params?.force) {
                window.history.replaceState(historyState, '', `#${tab}`);
            } else {
                window.history.pushState(historyState, '', `#${tab}`);
            }
        } catch {
            // 忽略 history 异常
        }
    }
    closeActiveTimePicker();
    closeActiveRouteFavoritesMenu();
    navEl.querySelectorAll('button[data-tab]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    view.innerHTML = '';
    try {
        TABS[tab].render(view, {
            params,
            navigate: (target, nextParams = {}) => switchTab(target, nextParams),
            rerender: () => switchTab(tab, { force: true }),
        });
    } catch (error) {
        view.innerHTML = `<div class="error-box">页面渲染失败：${esc(error.message)}</div>`;
    }
    window.scrollTo({ top: 0 });
    if (tab === 'monitor') {
        void refreshMonitors();
    }
}

// 浏览器前进/后退：回到之前打开过的标签页
window.addEventListener('popstate', (event) => {
    const targetTab = event.state?.__ticketTab;
    switchTab(TABS[targetTab] ? targetTab : 'direct', {}, { fromHistory: true });
});

function handleMonitorHit(hit) {
    if (!hit) return;
    state.monitorHits = [hit, ...(state.monitorHits || [])].slice(0, 200);
    emit('monitor-hit', hit);
    toast(hit.message || '有票提醒', 'hit', {
        title: `有票提醒 · ${hit.triggerLabel || ''}`,
        timeout: 20000,
    });
    playBeep();
    startTitleBlink('有票提醒');
    void refreshMonitors();
}

let eventSource = null;
function connectEvents() {
    if (eventSource) eventSource.close();
    try {
        eventSource = new EventSource(`/api/events?token=${encodeURIComponent(APP_TOKEN)}`);
    } catch {
        updateConn(false);
        return;
    }
    eventSource.addEventListener('hello', () => updateConn(true));
    eventSource.onopen = () => updateConn(true);
    eventSource.onerror = () => updateConn(false);
    eventSource.addEventListener('monitor-hit', (e) => {
        try {
            handleMonitorHit(JSON.parse(e.data));
        } catch {
            // ignore
        }
    });
    eventSource.addEventListener('monitors-updated', () => {
        void refreshMonitors();
    });
    eventSource.addEventListener('stations-updated', (e) => {
        try {
            state.stationsMeta = JSON.parse(e.data);
        } catch {
            // ignore
        }
    });
}

async function boot() {
    view.innerHTML = `<div class="empty"><span class="spinner"></span> 正在连接本地服务…</div>`;
    try {
        const data = await api('/api/bootstrap');
        state.version = data.version;
        state.today = data.today;
        state.dataDir = data.dataDir;
        state.settings = { ...state.settings, ...data.settings };
        state.favorites = data.favorites || { routes: [], trains: [], stations: [] };
        state.history = data.history || [];
        state.monitors = data.monitors || [];
        state.monitorHits = data.monitorHits || [];
        state.stationsMeta = data.stations || {};
        applyTheme();
        updateNavBadge();
        connectEvents();
        switchTab('direct', { force: true }, { replaceHistory: true });
    } catch (error) {
        view.innerHTML = `<div class="panel"><div class="error-box">无法加载应用数据：${esc(error.message)}</div><button type="button" class="primary-btn" id="boot-retry">重试</button></div>`;
        document.getElementById('boot-retry')?.addEventListener('click', () => void boot());
    }
}

navEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tab]');
    if (!btn) return;
    switchTab(btn.dataset.tab);
});

themeToggleBtn?.addEventListener('click', async () => {
    const next = state.settings.theme === 'dark' ? 'light' : 'dark';
    try {
        await saveSettings({ theme: next });
    } catch (error) {
        toast(error.message, 'error');
    }
});

settingsBtn?.addEventListener('click', () => openSettingsModal());

on('settings-changed', () => {
    applyTheme();
});
on('monitors-updated', () => {
    updateNavBadge();
});
on('monitor-hit', () => {
    updateNavBadge();
});

document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
        // 回到页面时停止标题闪烁
        stopTitleBlink();
    }
});

void boot();
