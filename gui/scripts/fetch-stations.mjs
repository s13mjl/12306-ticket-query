// 从 12306 官网拉取最新车站数据，写入 gui/data/stations.json
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const WEB_URL = 'https://www.12306.cn/index/';
const MISSING_STATIONS = [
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

async function text(url) {
    const res = await fetch(url, {
        headers: {
            'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
        },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.text();
}

const html = await text(WEB_URL);
const match = html.match(/\.(\/script\/core\/common\/station_name.+?\.js)/);
if (!match) throw new Error('未找到 station_name 脚本地址');
const stationNameJS = await text(new URL(match[0], WEB_URL));
const rawData = stationNameJS.replace("var station_names ='", '').replace("';", '');
const dataArray = rawData.split('|');
const keys = [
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
const stations = {};
for (let i = 0; i < Math.floor(dataArray.length / 10); i++) {
    const group = dataArray.slice(i * 10, i * 10 + 10);
    const station = {};
    keys.forEach((key, index) => {
        station[key] = group[index];
    });
    if (!station.station_code) continue;
    stations[station.station_code] = station;
}
for (const station of MISSING_STATIONS) {
    if (!stations[station.station_code]) stations[station.station_code] = station;
}

const dir = dirname(fileURLToPath(import.meta.url));
const out = resolve(dir, '../data/stations.json');
await writeFile(out, JSON.stringify({ fetchedAt: Date.now(), stations }), 'utf8');
console.log(`已写入 ${Object.keys(stations).length} 个车站 -> ${out}`);
