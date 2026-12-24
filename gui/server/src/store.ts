import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
    AppData,
    FavoriteRoute,
    FavoriteStation,
    FavoriteTrain,
    HistoryItem,
    MonitorHit,
    MonitorTask,
    Settings,
    StationRef,
} from './types.js';

export const APP_VERSION = '0.1.0';

function defaultSettings(): Settings {
    return {
        theme: 'light',
        refreshIntervalSec: 30,
        autoRefreshEnabled: true,
        historyLimit: 50,
        density: 'compact',
    };
}

function defaultData(): AppData {
    return {
        version: 1,
        settings: defaultSettings(),
        favorites: { routes: [], trains: [], stations: [] },
        history: [],
        monitors: [],
        monitorHits: [],
    };
}

export let dataDir = '';
let dataFile = '';
let data: AppData = defaultData();

export function getDataDir(): string {
    return dataDir || resolveDataDir();
}

export function resolveDataDir(): string {
    const override = process.env.APP_DATA_DIR?.trim();
    if (override) return override;
    const appData =
        process.env.APPDATA?.trim() ||
        join(homedir(), 'AppData', 'Roaming');
    return join(appData, '12306-gui');
}

function clampInt(value: any, min: number, max: number, fallback: number): number {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
}

export function sanitizeSettings(input: Partial<Settings> | undefined, base: Settings): Settings {
    const next: Settings = { ...base };
    if (!input || typeof input !== 'object') return next;
    if (input.theme === 'light' || input.theme === 'dark') next.theme = input.theme;
    if (input.refreshIntervalSec !== undefined) {
        next.refreshIntervalSec = clampInt(input.refreshIntervalSec, 3, 600, next.refreshIntervalSec);
    }
    if (input.autoRefreshEnabled !== undefined) {
        next.autoRefreshEnabled = Boolean(input.autoRefreshEnabled);
    }
    if (input.historyLimit !== undefined) {
        next.historyLimit = clampInt(input.historyLimit, 5, 1000, next.historyLimit);
    }
    if (input.density === 'compact' || input.density === 'comfortable') {
        next.density = input.density;
    }
    return next;
}

function sanitizeStationRef(ref: any): StationRef | null {
    if (!ref || typeof ref !== 'object') return null;
    const code = String(ref.code || '').trim().toUpperCase();
    const name = String(ref.name || '').trim();
    if (!code || !name) return null;
    return { code, name };
}

function sanitizeStationRefList(list: any): StationRef[] {
    if (!Array.isArray(list)) return [];
    const result: StationRef[] = [];
    const seen = new Set<string>();
    for (const item of list) {
        const ref = sanitizeStationRef(item);
        if (!ref || seen.has(ref.code)) continue;
        seen.add(ref.code);
        result.push(ref);
    }
    return result;
}

function historyMiddleCodes(item: { middle?: StationRef | null; middles?: StationRef[] }): string {
    const refs = item.middles?.length ? item.middles : item.middle ? [item.middle] : [];
    return refs.map((ref) => ref.code).join(',');
}

function normalizeData(raw: any): AppData {
    const base = defaultData();
    if (!raw || typeof raw !== 'object') return base;
    base.settings = sanitizeSettings(raw.settings, base.settings);
    if (raw.favorites && typeof raw.favorites === 'object') {
        if (Array.isArray(raw.favorites.routes)) {
            base.favorites.routes = raw.favorites.routes
                .map((r: any): FavoriteRoute | null => {
                    const from = sanitizeStationRef(r?.from);
                    const to = sanitizeStationRef(r?.to);
                    if (!from || !to) return null;
                    return {
                        id: String(r.id || randomUUID()),
                        from,
                        to,
                        label: r.label ? String(r.label) : undefined,
                        createdAt: Number(r.createdAt) || Date.now(),
                    };
                })
                .filter(Boolean) as FavoriteRoute[];
        }
        if (Array.isArray(raw.favorites.trains)) {
            base.favorites.trains = raw.favorites.trains
                .map((t: any): FavoriteTrain | null => {
                    const from = sanitizeStationRef(t?.from);
                    const to = sanitizeStationRef(t?.to);
                    const trainCode = String(t?.trainCode || '').trim().toUpperCase();
                    if (!trainCode) return null;
                    return {
                        id: String(t.id || randomUUID()),
                        trainCode,
                        from: from && to ? from : null,
                        to: from && to ? to : null,
                        createdAt: Number(t.createdAt) || Date.now(),
                    };
                })
                .filter(Boolean) as FavoriteTrain[];
        }
        if (Array.isArray(raw.favorites.stations)) {
            base.favorites.stations = raw.favorites.stations
                .map((s: any): FavoriteStation | null => {
                    const code = String(s?.code || '').trim().toUpperCase();
                    const name = String(s?.name || '').trim();
                    if (!code || !name) return null;
                    return {
                        id: String(s.id || randomUUID()),
                        code,
                        name,
                        createdAt: Number(s.createdAt) || Date.now(),
                    };
                })
                .filter(Boolean) as FavoriteStation[];
        }
    }
    if (Array.isArray(raw.history)) {
        base.history = raw.history
            .map((h: any): HistoryItem | null => {
                const from = sanitizeStationRef(h?.from);
                const to = sanitizeStationRef(h?.to);
                const date = String(h?.date || '');
                const type = h?.type === 'interline' ? 'interline' : 'direct';
                if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
                const middle = sanitizeStationRef(h?.middle);
                const middles = sanitizeStationRefList(h?.middles);
                const middleRef = middle || middles[0] || null;
                if (middleRef && !middles.length) middles.push(middleRef);
                return {
                    id: String(h.id || randomUUID()),
                    type,
                    from,
                    to,
                    middle: middleRef,
                    middles,
                    date,
                    createdAt: Number(h.createdAt) || Date.now(),
                };
            })
            .filter(Boolean) as HistoryItem[];
        base.history = base.history.slice(0, base.settings.historyLimit);
    }
    if (Array.isArray(raw.monitors)) {
        base.monitors = raw.monitors
            .map((m: any): MonitorTask | null => {
                const from = sanitizeStationRef(m?.from);
                const to = sanitizeStationRef(m?.to);
                const date = String(m?.date || '');
                if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
                const triggers = {
                    available: Boolean(m?.triggers?.available),
                    noneToAvailable: Boolean(m?.triggers?.noneToAvailable),
                    waitlist: Boolean(m?.triggers?.waitlist),
                };
                if (!triggers.available && !triggers.noneToAvailable && !triggers.waitlist) {
                    triggers.available = true;
                }
                return {
                    id: String(m.id || randomUUID()),
                    createdAt: Number(m.createdAt) || Date.now(),
                    from,
                    to,
                    date,
                    trainCodes: Array.isArray(m.trainCodes)
                        ? m.trainCodes.map((x: any) => String(x).trim().toUpperCase()).filter(Boolean)
                        : [],
                    seats: Array.isArray(m.seats)
                        ? m.seats.map((x: any) => String(x).trim()).filter(Boolean)
                        : [],
                    triggers,
                    enabled: m.enabled !== false,
                    expired: Boolean(m.expired),
                    baselineDone: Boolean(m.baselineDone),
                    state: m.state && typeof m.state === 'object' ? m.state : {},
                    lastCheckedAt: m.lastCheckedAt ? Number(m.lastCheckedAt) : null,
                    lastError: m.lastError ? String(m.lastError) : null,
                    lastSummary: m.lastSummary ? String(m.lastSummary) : null,
                    hitCount: Number(m.hitCount) || 0,
                };
            })
            .filter(Boolean) as MonitorTask[];
    }
    if (Array.isArray(raw.monitorHits)) {
        base.monitorHits = raw.monitorHits
            .filter((h: any) => h && typeof h === 'object' && h.id)
            .map((h: any): MonitorHit => ({
                id: String(h.id),
                taskId: String(h.taskId || ''),
                createdAt: Number(h.createdAt) || Date.now(),
                from: sanitizeStationRef(h.from) || { code: '', name: '' },
                to: sanitizeStationRef(h.to) || { code: '', name: '' },
                date: String(h.date || ''),
                trainCode: String(h.trainCode || ''),
                seatName: String(h.seatName || ''),
                price: Number(h.price) || 0,
                num: String(h.num || ''),
                statusText: String(h.statusText || ''),
                trigger:
                    h.trigger === 'noneToAvailable' || h.trigger === 'waitlist'
                        ? h.trigger
                        : 'available',
                triggerLabel: String(h.triggerLabel || ''),
                message: String(h.message || ''),
            }))
            .slice(0, 200);
    }
    return base;
}

export function initStore(): AppData {
    dataDir = resolveDataDir();
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(join(dataDir, 'cache'), { recursive: true });
    dataFile = join(dataDir, 'data.json');
    if (existsSync(dataFile)) {
        try {
            const raw = JSON.parse(readFileSync(dataFile, 'utf8'));
            data = normalizeData(raw);
        } catch {
            data = defaultData();
        }
    } else {
        data = defaultData();
    }
    saveStore();
    return data;
}

export function getData(): AppData {
    return data;
}

export function saveStore() {
    if (!dataFile) return;
    try {
        const tmp = `${dataFile}.tmp`;
        writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
        renameSync(tmp, dataFile);
    } catch (error) {
        console.error('保存本地数据失败：', error instanceof Error ? error.message : error);
    }
}

export function updateSettings(patch: Partial<Settings>): Settings {
    const previousLimit = data.settings.historyLimit;
    data.settings = sanitizeSettings(patch, data.settings);
    if (data.history.length > data.settings.historyLimit) {
        data.history = data.history.slice(0, data.settings.historyLimit);
    }
    saveStore();
    return data.settings;
}

export function addHistory(input: {
    type: 'direct' | 'interline';
    from: StationRef;
    to: StationRef;
    middle?: StationRef | null;
    middles?: StationRef[];
    date: string;
}): HistoryItem {
    const from = sanitizeStationRef(input.from);
    const to = sanitizeStationRef(input.to);
    if (!from || !to) throw new Error('站点信息无效');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error('日期无效');
    const middles = sanitizeStationRefList(input.middles);
    const middle = sanitizeStationRef(input.middle) || middles[0] || null;
    if (middle && !middles.length) middles.push(middle);
    const middleCodes = historyMiddleCodes({ middle, middles });
    const existingIndex = data.history.findIndex(
        (h) =>
            h.type === input.type &&
            h.from.code === from.code &&
            h.to.code === to.code &&
            historyMiddleCodes(h) === middleCodes &&
            h.date === input.date
    );
    if (existingIndex >= 0) {
        data.history.splice(existingIndex, 1);
    }
    const item: HistoryItem = {
        id: randomUUID(),
        type: input.type,
        from,
        to,
        middle,
        middles,
        date: input.date,
        createdAt: Date.now(),
    };
    data.history.unshift(item);
    data.history = data.history.slice(0, data.settings.historyLimit);
    saveStore();
    return item;
}

export function deleteHistory(id: string) {
    data.history = data.history.filter((h) => h.id !== id);
    saveStore();
}

export function clearHistory() {
    data.history = [];
    saveStore();
}

export function addFavoriteRoute(input: { from: StationRef; to: StationRef }): FavoriteRoute {
    const from = sanitizeStationRef(input.from);
    const to = sanitizeStationRef(input.to);
    if (!from || !to) throw new Error('站点信息无效');
    const existing = data.favorites.routes.find(
        (r) => r.from.code === from.code && r.to.code === to.code
    );
    if (existing) return existing;
    const item: FavoriteRoute = {
        id: randomUUID(),
        from,
        to,
        createdAt: Date.now(),
    };
    data.favorites.routes.unshift(item);
    saveStore();
    return item;
}

export function deleteFavoriteRoute(id: string) {
    data.favorites.routes = data.favorites.routes.filter((r) => r.id !== id);
    saveStore();
}

export function addFavoriteTrain(input: {
    trainCode: string;
    from?: StationRef | null;
    to?: StationRef | null;
}): FavoriteTrain {
    const from = sanitizeStationRef(input.from);
    const to = sanitizeStationRef(input.to);
    const routeFrom = from && to ? from : null;
    const routeTo = from && to ? to : null;
    const trainCode = String(input.trainCode || '').trim().toUpperCase();
    if (!trainCode) throw new Error('车次收藏信息无效');
    const existing = data.favorites.trains.find(
        (t) =>
            t.trainCode === trainCode &&
            (t.from?.code || '') === (routeFrom?.code || '') &&
            (t.to?.code || '') === (routeTo?.code || '')
    );
    if (existing) return existing;
    const item: FavoriteTrain = {
        id: randomUUID(),
        trainCode,
        from: routeFrom,
        to: routeTo,
        createdAt: Date.now(),
    };
    data.favorites.trains.unshift(item);
    saveStore();
    return item;
}

export function deleteFavoriteTrain(id: string) {
    data.favorites.trains = data.favorites.trains.filter((t) => t.id !== id);
    saveStore();
}

export function addFavoriteStation(input: { code: string; name: string }): FavoriteStation {
    const station = sanitizeStationRef(input);
    if (!station) throw new Error('车站收藏信息无效');
    const existing = data.favorites.stations.find((s) => s.code === station.code);
    if (existing) return existing;
    const item: FavoriteStation = {
        id: randomUUID(),
        code: station.code,
        name: station.name,
        createdAt: Date.now(),
    };
    data.favorites.stations.unshift(item);
    saveStore();
    return item;
}

export function deleteFavoriteStation(id: string) {
    data.favorites.stations = data.favorites.stations.filter((s) => s.id !== id);
    saveStore();
}

export function importBackup(input: { favorites?: any; history?: any }): {
    favorites: AppData['favorites'];
    history: HistoryItem[];
} {
    if (!input || typeof input !== 'object') throw new Error('备份文件格式无效');
    if (input.favorites && typeof input.favorites === 'object') {
        const normalized = normalizeData({
            favorites: input.favorites,
        }).favorites;
        for (const route of normalized.routes) {
            if (
                !data.favorites.routes.some(
                    (r) => r.from.code === route.from.code && r.to.code === route.to.code
                )
            ) {
                data.favorites.routes.push({ ...route, id: randomUUID() });
            }
        }
        for (const train of normalized.trains) {
            if (
                !data.favorites.trains.some(
                    (t) =>
                        t.trainCode === train.trainCode &&
                        (t.from?.code || '') === (train.from?.code || '') &&
                        (t.to?.code || '') === (train.to?.code || '')
                )
            ) {
                data.favorites.trains.push({ ...train, id: randomUUID() });
            }
        }
        for (const station of normalized.stations) {
            if (!data.favorites.stations.some((s) => s.code === station.code)) {
                data.favorites.stations.push({ ...station, id: randomUUID() });
            }
        }
    }
    if (Array.isArray(input.history)) {
        const normalized = normalizeData({ history: input.history, settings: data.settings }).history;
        for (const item of normalized) {
            if (
                !data.history.some(
                    (h) =>
                        h.type === item.type &&
                        h.from.code === item.from.code &&
                        h.to.code === item.to.code &&
                        historyMiddleCodes(h) === historyMiddleCodes(item) &&
                        h.date === item.date
                )
            ) {
                data.history.push({ ...item, id: randomUUID() });
            }
        }
        data.history.sort((a, b) => b.createdAt - a.createdAt);
        data.history = data.history.slice(0, data.settings.historyLimit);
    }
    saveStore();
    return { favorites: data.favorites, history: data.history };
}
