import { getTodayShanghai } from './api12306.js';
import {
    getStationByCode,
    getStationsByCity,
    resolveStation,
    searchStations,
    toSummary,
} from './stations.js';
import type { StationSummary } from './types.js';

const SALE_TIME_URL = 'https://www.12306.cn/index/otn/index12306/queryAllCacheSaleTime';
const RELATED_STATIONS_URL = 'https://www.12306.cn/index/otn/index12306/queryScSname';
const SALE_TIME_REFERER = 'https://www.12306.cn/index/view/infos/sale_time.html';
const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export type SaleTimeStation = {
    code: string;
    name: string;
    city: string;
    saleTime: string;
    isTarget: boolean;
};

type RawSaleTimeEntry = {
    code: string;
    name: string;
    saleTime: string;
};

type SaleTimeSnapshot = {
    entries: Map<string, RawSaleTimeEntry>;
    updatedAt: number;
    expiresAt: number;
};

let snapshot: SaleTimeSnapshot | null = null;
let inflight: Promise<SaleTimeSnapshot> | null = null;
const relatedStationsCache = new Map<string, { codes: string[]; expiresAt: number }>();

function saleTimeHeaders(): Record<string, string> {
    return {
        'User-Agent': UA,
        Referer: SALE_TIME_REFERER,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Accept: 'application/json, text/javascript, */*; q=0.01',
    };
}

// 12306 官网“起售时间”页会按所选车站返回同城主要车站列表（如北京南 -> 北京市 13 个主要车站）
async function fetchRelatedStationCodes(stationCode: string): Promise<string[]> {
    const code = String(stationCode || '').toUpperCase();
    const cached = relatedStationsCache.get(code);
    if (cached && Date.now() < cached.expiresAt) return cached.codes;
    try {
        const body = new URLSearchParams({ station_telecode: code }).toString();
        const response = await fetch(RELATED_STATIONS_URL, {
            method: 'POST',
            headers: saleTimeHeaders(),
            body,
            signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) return [];
        const json = await response.json();
        const list = Array.isArray(json?.data) ? json.data : [];
        const codes = list
            .map((item: any) => String(item ?? '').split(',')[0].trim().toUpperCase())
            .filter(Boolean);
        if (codes.length) {
            relatedStationsCache.set(code, {
                codes,
                expiresAt: Date.now() + CACHE_TTL_MS,
            });
        }
        return codes;
    } catch {
        return [];
    }
}

function cleanStationName(value: unknown): string {
    return String(value ?? '').replace(/\s+/g, '');
}

function formatSaleClock(value: unknown): string {
    const raw = String(value ?? '').trim();
    const match = /^(\d{1,2}):?(\d{2})$/.exec(raw);
    if (!match) return '';
    const hour = parseInt(match[1], 10);
    const minute = parseInt(match[2], 10);
    if (hour > 23 || minute > 59) return '';
    return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

async function fetchSaleTimeSnapshot(): Promise<SaleTimeSnapshot> {
    let response: Response;
    try {
        response = await fetch(SALE_TIME_URL, {
            method: 'POST',
            headers: saleTimeHeaders(),
            body: '',
            signal: AbortSignal.timeout(15000),
        });
    } catch (error) {
        throw new Error(
            `请求 12306 起售时间失败（${error instanceof Error ? error.message : '网络错误'}）`
        );
    }
    if (!response.ok) {
        throw new Error(`12306 起售时间请求失败（HTTP ${response.status}）`);
    }
    const text = await response.text();
    let json: any;
    try {
        json = JSON.parse(text);
    } catch {
        throw new Error('12306 起售时间返回数据格式异常');
    }
    const data = Array.isArray(json?.data) ? json.data : [];
    if (!json?.status || !data.length) {
        throw new Error('获取 12306 起售时间数据失败');
    }
    const today = getTodayShanghai().replaceAll('-', '');
    const entries = new Map<string, RawSaleTimeEntry>();
    for (const item of data) {
        const code = String(item?.station_telecode || '').trim().toUpperCase();
        if (!code) continue;
        const startDate = String(item?.start_date || '').trim();
        const stopDate = String(item?.stop_date || '').trim();
        if (startDate && today < startDate) continue;
        if (stopDate && today > stopDate) continue;
        const saleTime = formatSaleClock(item?.sale_time);
        const name = cleanStationName(item?.station_name);
        if (!saleTime || !name) continue;
        entries.set(code, { code, name, saleTime });
    }
    if (!entries.size) throw new Error('获取 12306 起售时间数据失败');
    const now = Date.now();
    return { entries, updatedAt: now, expiresAt: now + CACHE_TTL_MS };
}

async function getSaleTimeSnapshot(): Promise<SaleTimeSnapshot> {
    if (snapshot && Date.now() < snapshot.expiresAt) return snapshot;
    if (!inflight) {
        inflight = fetchSaleTimeSnapshot().finally(() => {
            inflight = null;
        });
    }
    try {
        snapshot = await inflight;
    } catch (error) {
        // 刷新失败时保留已缓存的旧数据，避免起售时间查询直接不可用
        if (!snapshot) throw error;
    }
    return snapshot;
}

function resolveInputStation(raw: string) {
    const exact = resolveStation(raw);
    if (exact) return exact;
    const matches = searchStations(raw, 1);
    if (!matches.length) return null;
    return getStationByCode(matches[0].code) || null;
}

export type SaleTimeQueryResult = {
    station: StationSummary;
    city: string;
    stations: SaleTimeStation[];
    today: string;
    updatedAt: number;
};

export async function querySaleTimes(stationInput: string): Promise<SaleTimeQueryResult> {
    const raw = String(stationInput || '').trim();
    if (!raw) throw new Error('请选择或输入车站');
    const station = resolveInputStation(raw);
    if (!station) throw new Error(`未找到车站：${raw}`);
    const data = await getSaleTimeSnapshot();
    const targetCode = String(station.station_code || '').toUpperCase();
    const city = String(station.city || '').trim();
    const relatedCodes = await fetchRelatedStationCodes(targetCode);
    const fallbackStations =
        relatedCodes.length || !city ? [] : getStationsByCity(city);
    const codes: string[] = [];
    const addCode = (code: string) => {
        if (code && !codes.includes(code)) codes.push(code);
    };
    for (const code of relatedCodes) addCode(code);
    for (const item of fallbackStations) addCode(String(item.station_code || '').toUpperCase());
    addCode(targetCode);

    const stations: SaleTimeStation[] = [];
    for (const code of codes) {
        const entry = data.entries.get(code);
        if (!entry && code !== targetCode) continue;
        const local = getStationByCode(code);
        stations.push({
            code,
            name: entry?.name || cleanStationName(local?.station_name) || code,
            city,
            saleTime: entry?.saleTime || '',
            isTarget: code === targetCode,
        });
    }

    // 同城别名站（如“广州白云”与带空格的别名）清理后同名同时间只保留一条，优先保留当前查询站
    const deduped = new Map<string, SaleTimeStation>();
    for (const item of stations) {
        const key = `${item.name}|${item.saleTime}`;
        const existing = deduped.get(key);
        if (!existing || item.isTarget) deduped.set(key, item);
    }
    const sorted = [...deduped.values()].sort((a, b) => {
        if (!a.saleTime !== !b.saleTime) return a.saleTime ? -1 : 1;
        return (
            a.saleTime.localeCompare(b.saleTime) ||
            a.name.localeCompare(b.name, 'zh-CN') ||
            a.code.localeCompare(b.code)
        );
    });

    return {
        station: toSummary(station),
        city,
        stations: sorted,
        today: getTodayShanghai(),
        updatedAt: data.updatedAt,
    };
}
