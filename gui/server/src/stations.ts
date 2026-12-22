import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import builtinData from '../../data/stations.json' with { type: 'json' };
import type { StationData, StationSummary } from './types.js';

const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const WEB_URL = 'https://www.12306.cn/index/';
const MISSING_STATIONS: StationData[] = [
    {
        station_id: '@cdd',
        station_name: '成  都东',
        station_code: 'WEI',
        station_pinyin: 'chengdudong',
        station_short: 'cdd',
        station_index: '',
        code: '1707',
        city: '成都',
        r1: '',
        r2: '',
    },
];

let stations: Record<string, StationData> = {};
let nameMap = new Map<string, StationData>();
let cityStations = new Map<string, StationData[]>();
let cityCodeMap = new Map<string, StationData>();
let builtinFetchedAt: number = Number((builtinData as any).fetchedAt) || 0;
let cachePath = '';
let lastUpdatedAt = builtinFetchedAt;
let lastSource: 'builtin' | 'cache' | 'network' = 'builtin';

function cleanName(name: string): string {
    return name.replace(/\s+/g, '');
}

function rebuildIndexes() {
    nameMap = new Map();
    cityStations = new Map();
    cityCodeMap = new Map();
    for (const station of Object.values(stations)) {
        const name = cleanName(station.station_name);
        if (name) nameMap.set(name, station);
        const city = (station.city || '').trim();
        if (!city) continue;
        if (!cityStations.has(city)) cityStations.set(city, []);
        cityStations.get(city)!.push(station);
    }
    for (const [city, list] of cityStations) {
        const exact = list.find((s) => cleanName(s.station_name) === city);
        if (exact) cityCodeMap.set(city, exact);
    }
}

function loadStationsObject(obj: Record<string, StationData>) {
    const next: Record<string, StationData> = {};
    for (const [code, station] of Object.entries(obj || {})) {
        if (!station || !station.station_code) continue;
        next[code] = station;
    }
    for (const station of MISSING_STATIONS) {
        if (!next[station.station_code]) next[station.station_code] = station;
    }
    if (Object.keys(next).length < 1000) {
        throw new Error('车站数据不完整');
    }
    stations = next;
    rebuildIndexes();
}

export function initStations(dataDir: string) {
    cachePath = join(dataDir, 'cache', 'stations.json');
    // 先加载内置数据，保证离线可用
    loadStationsObject((builtinData as any).stations as Record<string, StationData>);
    lastUpdatedAt = builtinFetchedAt;
    lastSource = 'builtin';
    try {
        if (existsSync(cachePath)) {
            const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
            if (cached?.stations && Object.keys(cached.stations).length > 1000) {
                loadStationsObject(cached.stations);
                lastUpdatedAt = Number(cached.fetchedAt) || Date.now();
                lastSource = 'cache';
            }
        }
    } catch {
        // 缓存损坏时继续使用内置数据
    }
}

export function getStationsMeta() {
    return {
        count: Object.keys(stations).length,
        updatedAt: lastUpdatedAt,
        source: lastSource,
    };
}

export function getStationByCode(code: string): StationData | undefined {
    return stations[code?.toUpperCase?.()];
}

export function getStationsByCity(city: string): StationData[] {
    return cityStations.get(String(city || '').trim()) || [];
}

export function toSummary(station: StationData): StationSummary {
    return {
        code: station.station_code,
        name: cleanName(station.station_name),
        city: (station.city || '').trim(),
        pinyin: station.station_pinyin || '',
        short: station.station_short || '',
    };
}

/**
 * 接受三字码、中文站名（可带“站”）、城市名（取代表站）
 */
export function resolveStation(input: string): StationData | null {
    if (!input) return null;
    const raw = String(input).trim();
    if (!raw) return null;
    let candidate: string | null = null;
    if (/^[A-Za-z]{3}$/.test(raw)) {
        candidate = raw.toUpperCase();
        if (stations[candidate]) return stations[candidate];
    }
    const name = cleanName(raw.replace(/站$/, ''));
    if (nameMap.has(name)) return nameMap.get(name)!;
    if (cityCodeMap.has(raw)) return cityCodeMap.get(raw)!;
    if (cityCodeMap.has(name)) return cityCodeMap.get(name)!;
    // 城市有多站但没有与城市同名车站时，取第一站
    if (cityStations.has(name)) return cityStations.get(name)![0];
    if (cityStations.has(raw)) return cityStations.get(raw)![0];
    return null;
}

export function searchStations(query: string, limit = 12): StationSummary[] {
    const raw = (query || '').trim();
    if (!raw) return [];
    const q = cleanName(raw).toLowerCase();
    const scored: { station: StationData; score: number }[] = [];
    for (const station of Object.values(stations)) {
        const name = cleanName(station.station_name);
        const nameL = name.toLowerCase();
        const pinyin = (station.station_pinyin || '').toLowerCase();
        const short = (station.station_short || '').toLowerCase();
        const city = (station.city || '').trim();
        const cityL = city.toLowerCase();
        const codeL = station.station_code.toLowerCase();
        let score = 0;
        if (nameL === q) score = 100;
        else if (codeL === q) score = 96;
        else if (pinyin === q) score = 94;
        else if (short === q) score = 90;
        else if (nameL.startsWith(q)) score = 86 - Math.min(nameL.length - q.length, 10) * 0.2;
        else if (pinyin.startsWith(q)) score = 82 - Math.min(pinyin.length - q.length, 12) * 0.2;
        else if (short.startsWith(q)) score = 78;
        else if (nameL.includes(q)) score = 68;
        else if (pinyin.includes(q)) score = 60;
        else if (city && (cityL === q || cityL.startsWith(q))) score = cityL === q ? 72 : 64;
        else if (codeL === q) score = 62;
        if (score > 0) scored.push({ station, score });
    }
    scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const aCity = cleanName(a.station.station_name) === (a.station.city || '').trim() ? 0 : 1;
        const bCity = cleanName(b.station.station_name) === (b.station.city || '').trim() ? 0 : 1;
        if (aCity !== bCity) return aCity - bCity;
        return cleanName(a.station.station_name).localeCompare(cleanName(b.station.station_name), 'zh-CN');
    });
    return scored.slice(0, limit).map((s) => toSummary(s.station));
}

function parseStationsJs(raw: string): Record<string, StationData> {
    const dataArray = raw.split('|');
    const keys: (keyof StationData)[] = [
        'station_id',
        'station_name',
        'station_code',
        'station_pinyin',
        'station_short',
        'station_index',
        'code',
        'city',
        'r1',
        'r2',
    ];
    const result: Record<string, StationData> = {};
    for (let i = 0; i < Math.floor(dataArray.length / 10); i++) {
        const group = dataArray.slice(i * 10, i * 10 + 10);
        const station: Partial<StationData> = {};
        keys.forEach((key, index) => {
            station[key] = group[index];
        });
        if (!station.station_code) continue;
        result[station.station_code] = station as StationData;
    }
    return result;
}

export async function refreshStationsFromNetwork(): Promise<ReturnType<typeof getStationsMeta>> {
    const timeout = AbortSignal.timeout(20000);
    const htmlRes = await fetch(WEB_URL, {
        headers: { 'User-Agent': UA },
        signal: timeout,
    });
    if (!htmlRes.ok) throw new Error(`获取 12306 首页失败（HTTP ${htmlRes.status}）`);
    const html = await htmlRes.text();
    const match = html.match(/\.(\/script\/core\/common\/station_name.+?\.js)/);
    if (!match) throw new Error('未在 12306 首页找到车站数据脚本');
    const jsUrl = new URL(match[0], WEB_URL).toString();
    const jsRes = await fetch(jsUrl, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(20000),
    });
    if (!jsRes.ok) throw new Error(`获取车站数据失败（HTTP ${jsRes.status}）`);
    const js = await jsRes.text();
    const rawData = js.replace("var station_names ='", '').replace("';", '');
    const parsed = parseStationsJs(rawData);
    if (Object.keys(parsed).length < 1000) throw new Error('解析到的车站数据不完整');
    for (const station of MISSING_STATIONS) {
        if (!parsed[station.station_code]) parsed[station.station_code] = station;
    }
    loadStationsObject(parsed);
    lastUpdatedAt = Date.now();
    lastSource = 'network';
    try {
        mkdirSync(dirname(cachePath), { recursive: true });
        writeFileSync(
            cachePath,
            JSON.stringify({ fetchedAt: lastUpdatedAt, stations: parsed }),
            'utf8'
        );
    } catch {
        // 写缓存失败不影响本次使用
    }
    return getStationsMeta();
}

export function shouldRefreshStations(): boolean {
    return Date.now() - lastUpdatedAt > 24 * 60 * 60 * 1000;
}
