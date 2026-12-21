import { api } from './api.js';

export const state = {
    settings: {
        theme: 'light',
        refreshIntervalSec: 30,
        autoRefreshEnabled: true,
        historyLimit: 50,
        density: 'compact',
    },
    today: '',
    favorites: { routes: [], trains: [], stations: [] },
    history: [],
    monitors: [],
    monitorHits: [],
    stationsMeta: {},
    dataDir: '',
    version: '',
    activeTab: 'direct',
};

const listeners = new Map();

export function on(event, handler) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    return () => listeners.get(event)?.delete(handler);
}

export function emit(event, detail) {
    const set = listeners.get(event);
    if (!set) return;
    for (const handler of Array.from(set)) {
        try {
            handler(detail);
        } catch (error) {
            console.error(`事件处理异常 ${event}:`, error);
        }
    }
}

export async function saveSettings(patch) {
    const data = await api('/api/settings', { method: 'PATCH', body: patch });
    state.settings = data.settings;
    if (Array.isArray(data.history)) state.history = data.history;
    emit('settings-changed', data.settings);
    return data.settings;
}

export async function refreshMonitors() {
    try {
        const data = await api('/api/monitors');
        state.monitors = data.monitors || [];
        state.monitorHits = data.monitorHits || [];
        emit('monitors-updated');
        return data;
    } catch (error) {
        emit('monitors-error', error.message);
        return null;
    }
}
