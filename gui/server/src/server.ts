import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { ASSETS } from './assets.generated.js';
import {
    getInterlineDiscoveryJob,
    getTodayShanghai,
    queryInterline,
    queryInterlinePriceCalendar,
    startInterlineDiscovery,
    queryMultiTransferRoutes,
    queryPriceCalendar,
    queryRouteStations,
    queryTickets,
    queryTimetable,
} from './api12306.js';
import { querySaleTimes } from './saletimes.js';
import {
    checkTaskNow,
    clearMonitorHits,
    configureMonitor,
    createMonitorTask,
    deleteMonitorTask,
    refreshExpiredTasks,
    rescheduleMonitor,
    startMonitorScheduler,
    updateMonitorTask,
} from './monitor.js';
import {
    getStationsMeta,
    initStations,
    refreshStationsFromNetwork,
    searchStations,
    shouldRefreshStations,
} from './stations.js';
import {
    APP_VERSION,
    addFavoriteRoute,
    addFavoriteStation,
    addFavoriteTrain,
    addHistory,
    clearHistory,
    deleteFavoriteRoute,
    deleteFavoriteStation,
    deleteFavoriteTrain,
    deleteHistory,
    getData,
    getDataDir,
    importBackup,
    initStore,
    saveStore,
    updateSettings,
} from './store.js';

const TOKEN = randomBytes(18).toString('hex');
const sseClients = new Set<ServerResponse>();

function broadCast(event: string, payload: any) {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
        try {
            res.write(chunk);
        } catch {
            sseClients.delete(res);
        }
    }
}

function sendJson(res: ServerResponse, status: number, body: any) {
    const text = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
    });
    res.end(text);
}

function sendError(res: ServerResponse, status: number, message: string) {
    sendJson(res, status, { ok: false, error: message });
}

function sendOk(res: ServerResponse, data: any) {
    sendJson(res, 200, { ok: true, data });
}

function readJsonBody(req: IncomingMessage): Promise<any> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;
        req.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > 1024 * 1024) {
                reject(new Error('请求内容过大'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (!chunks.length) {
                resolve({});
                return;
            }
            try {
                const text = Buffer.concat(chunks).toString('utf8');
                resolve(text.trim() ? JSON.parse(text) : {});
            } catch {
                reject(new Error('请求 JSON 格式错误'));
            }
        });
        req.on('error', (error) => reject(error));
    });
}

function contentTypeFor(path: string): string {
    if (path.endsWith('.html')) return 'text/html; charset=utf-8';
    if (path.endsWith('.css')) return 'text/css; charset=utf-8';
    if (path.endsWith('.js')) return 'application/javascript; charset=utf-8';
    if (path.endsWith('.svg')) return 'image/svg+xml';
    if (path.endsWith('.json')) return 'application/json; charset=utf-8';
    return 'application/octet-stream';
}

let activePort = 0;
let shuttingDown = false;

function checkLocalRequest(req: IncomingMessage, res: ServerResponse): boolean {
    const host = (req.headers.host || '').toLowerCase();
    const allowedHosts = [`127.0.0.1:${activePort}`, `localhost:${activePort}`];
    if (host && !allowedHosts.includes(host)) {
        sendError(res, 403, '禁止的 Host');
        return false;
    }
    const origin = req.headers.origin;
    if (origin) {
        const ok = allowedHosts.some((h) => origin === `http://${h}`);
        if (!ok) {
            sendError(res, 403, '禁止的请求来源');
            return false;
        }
    }
    return true;
}

function checkToken(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
    const headerToken = req.headers['x-app-token'];
    const token =
        (typeof headerToken === 'string' ? headerToken : '') ||
        url.searchParams.get('token') ||
        '';
    if (token !== TOKEN) {
        sendError(res, 401, '访问令牌无效，请重新从系统托盘打开界面');
        return false;
    }
    return true;
}

function handleSse(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (!checkToken(req, res, url)) return;
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
    });
    res.write(`event: hello\ndata: ${JSON.stringify({ now: Date.now() })}\n\n`);
    sseClients.add(res);
    const heartbeat = setInterval(() => {
        try {
            res.write(`: ping ${Date.now()}\n\n`);
        } catch {
            // ignore
        }
    }, 15000);
    req.on('close', () => {
        clearInterval(heartbeat);
        sseClients.delete(res);
    });
}

function renderHtml(template: string): string {
    return template
        .replaceAll('__INJECT_TOKEN__', TOKEN)
        .replaceAll('__INJECT_VERSION__', APP_VERSION);
}

function runtimeFilePath() {
    return join(getDataDir(), 'runtime.json');
}

function shutdown(server: ReturnType<typeof createServer>, code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const res of sseClients) {
        try {
            res.end();
        } catch {
            // ignore
        }
    }
    sseClients.clear();
    try {
        const file = runtimeFilePath();
        if (existsSync(file)) {
            const runtime = JSON.parse(readFileSync(file, 'utf8'));
            if (runtime?.pid === process.pid) unlinkSync(file);
        }
    } catch {
        // ignore
    }
    try {
        server.close(() => process.exit(code));
    } catch {
        process.exit(code);
    }
    setTimeout(() => process.exit(code), 600).unref();
}

async function handleApi(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    method: string,
    path: string
): Promise<boolean> {
    if (path === '/api/events' && method === 'GET') {
        handleSse(req, res, url);
        return true;
    }
    if (!path.startsWith('/api/')) return false;
    if (!checkToken(req, res, url)) return true;
    if (path === '/api/bootstrap' && method === 'GET') {
        refreshExpiredTasks();
        sendOk(res, {
            version: APP_VERSION,
            today: getTodayShanghai(),
            dataDir: getDataDir(),
            settings: getData().settings,
            favorites: getData().favorites,
            history: getData().history,
            monitors: getData().monitors,
            monitorHits: getData().monitorHits,
            stations: getStationsMeta(),
        });
        return true;
    }
    if (path === '/api/stations/search' && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        sendOk(res, { items: searchStations(q, 12) });
        return true;
    }
    if (path === '/api/stations/refresh' && method === 'POST') {
        const meta = await refreshStationsFromNetwork();
        broadCast('stations-updated', meta);
        sendOk(res, meta);
        return true;
    }
    if (path === '/api/sale-times' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await querySaleTimes(body.station);
        sendOk(res, result);
        return true;
    }
    if (path === '/api/tickets' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await queryTickets({
            date: body.date,
            from: body.from,
            to: body.to,
            trainFilterFlags: body.trainFilterFlags || '',
            earliestStartTime: body.earliestStartTime ?? 0,
            latestStartTime: body.latestStartTime ?? 24,
            sortFlag: body.sortFlag || '',
            sortReverse: Boolean(body.sortReverse),
            limitedNum: body.limitedNum ?? 0,
        });
        sendOk(res, result);
        return true;
    }
    if (path === '/api/interline/discover-stations' && method === 'POST') {
        const body = await readJsonBody(req);
        const job = await startInterlineDiscovery({
            date: body.date,
            from: body.from,
            to: body.to,
            force: Boolean(body.force),
            strictFrom: Boolean(body.strictFrom),
            strictTo: Boolean(body.strictTo),
        });
        sendOk(res, job);
        return true;
    }
    if (path === '/api/interline/discover-stations' && method === 'GET') {
        const jobId = url.searchParams.get('jobId') || '';
        sendOk(res, getInterlineDiscoveryJob(jobId));
        return true;
    }
    if (path === '/api/interline' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await queryInterline({
            date: body.date,
            from: body.from,
            to: body.to,
            middleStation: body.middleStation || '',
            middleStations: body.middleStations,
            strictFrom: Boolean(body.strictFrom),
            strictTo: Boolean(body.strictTo),
            strictMiddle: Boolean(body.strictMiddle),
            showWZ: Boolean(body.showWZ),
            includeNoTicket: body.includeNoTicket !== false,
            trainFilterFlags: body.trainFilterFlags || '',
            earliestStartTime: body.earliestStartTime ?? 0,
            latestStartTime: body.latestStartTime ?? 24,
            sortFlag: body.sortFlag || '',
            sortReverse: Boolean(body.sortReverse),
            limitedNum: body.limitedNum ?? 10,
        });
        sendOk(res, result);
        return true;
    }
    if (path === '/api/route-stations' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await queryRouteStations(body.trainCode, body.date);
        sendOk(res, result);
        return true;
    }
    if (path === '/api/timetable' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await queryTimetable({
            mode: body.mode,
            date: body.date,
            trainCode: body.trainCode,
            station: body.station,
            from: body.from,
            to: body.to,
        });
        sendOk(res, result);
        return true;
    }
    if (path === '/api/multi-transfer' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await queryMultiTransferRoutes({
            date: body.date,
            from: body.from,
            to: body.to,
            minTransferMinutes: body.minTransferMinutes,
            maxTransferMinutes: body.maxTransferMinutes,
            startFrom: body.startFrom,
            startTo: body.startTo,
            arriveFrom: body.arriveFrom,
            arriveTo: body.arriveTo,
        });
        sendOk(res, result);
        return true;
    }
    if (path === '/api/price-calendar' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await queryPriceCalendar({
            from: body.from,
            to: body.to,
            startDate: body.startDate,
            endDate: body.endDate,
        });
        sendOk(res, result);
        return true;
    }
    if (path === '/api/interline-price-calendar' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await queryInterlinePriceCalendar({
            from: body.from,
            to: body.to,
            middleStation: body.middleStation || '',
            middleStations: body.middleStations,
            strictFrom: Boolean(body.strictFrom),
            strictTo: Boolean(body.strictTo),
            strictMiddle: body.strictMiddle !== false,
            showWZ: Boolean(body.showWZ),
            onlyAvailable: Boolean(body.onlyAvailable),
            startDate: body.startDate,
            endDate: body.endDate,
            limitedNum: body.limitedNum,
        });
        sendOk(res, result);
        return true;
    }
    if (path === '/api/history' && method === 'POST') {
        const body = await readJsonBody(req);
        const item = addHistory({
            type: body.type === 'interline' ? 'interline' : 'direct',
            from: body.from,
            to: body.to,
            middle: body.middle,
            middles: body.middles,
            date: body.date,
        });
        sendOk(res, { item, history: getData().history });
        return true;
    }
    if (path === '/api/history' && method === 'DELETE') {
        clearHistory();
        sendOk(res, { history: [] });
        return true;
    }
    if (path.startsWith('/api/history/') && method === 'DELETE') {
        const id = decodeURIComponent(path.slice('/api/history/'.length));
        deleteHistory(id);
        sendOk(res, { history: getData().history });
        return true;
    }
    if (path === '/api/favorites/routes' && method === 'POST') {
        const body = await readJsonBody(req);
        const item = addFavoriteRoute({ from: body.from, to: body.to });
        sendOk(res, { item, favorites: getData().favorites });
        return true;
    }
    if (path.startsWith('/api/favorites/routes/') && method === 'DELETE') {
        const id = decodeURIComponent(path.slice('/api/favorites/routes/'.length));
        deleteFavoriteRoute(id);
        sendOk(res, { favorites: getData().favorites });
        return true;
    }
    if (path === '/api/favorites/trains' && method === 'POST') {
        const body = await readJsonBody(req);
        const item = addFavoriteTrain({
            trainCode: body.trainCode,
            from: body.from,
            to: body.to,
        });
        sendOk(res, { item, favorites: getData().favorites });
        return true;
    }
    if (path.startsWith('/api/favorites/trains/') && method === 'DELETE') {
        const id = decodeURIComponent(path.slice('/api/favorites/trains/'.length));
        deleteFavoriteTrain(id);
        sendOk(res, { favorites: getData().favorites });
        return true;
    }
    if (path === '/api/favorites/stations' && method === 'POST') {
        const body = await readJsonBody(req);
        const item = addFavoriteStation({ code: body.code, name: body.name });
        sendOk(res, { item, favorites: getData().favorites });
        return true;
    }
    if (path.startsWith('/api/favorites/stations/') && method === 'DELETE') {
        const id = decodeURIComponent(path.slice('/api/favorites/stations/'.length));
        deleteFavoriteStation(id);
        sendOk(res, { favorites: getData().favorites });
        return true;
    }
    if (path === '/api/data/import' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = importBackup(body);
        sendOk(res, result);
        return true;
    }
    if (path === '/api/settings' && method === 'PATCH') {
        const body = await readJsonBody(req);
        const prevInterval = getData().settings.refreshIntervalSec;
        const settings = updateSettings(body);
        if (settings.refreshIntervalSec !== prevInterval) rescheduleMonitor();
        sendOk(res, { settings, history: getData().history });
        return true;
    }
    if (path === '/api/monitors' && method === 'GET') {
        refreshExpiredTasks();
        sendOk(res, {
            monitors: getData().monitors,
            monitorHits: getData().monitorHits,
        });
        return true;
    }
    if (path === '/api/monitors' && method === 'POST') {
        const body = await readJsonBody(req);
        const task = await createMonitorTask({
            from: body.from,
            to: body.to,
            date: body.date,
            trainCodes: body.trainCodes || [],
            seats: body.seats || [],
            triggers: body.triggers || {},
        });
        sendOk(res, {
            task,
            monitors: getData().monitors,
            monitorHits: getData().monitorHits,
        });
        return true;
    }
    if (path === '/api/monitors-hits' && method === 'DELETE') {
        clearMonitorHits();
        sendOk(res, { monitorHits: [] });
        return true;
    }
    const checkMatch = path.match(/^\/api\/monitors\/([^/]+)\/check$/);
    if (checkMatch && method === 'POST') {
        const id = decodeURIComponent(checkMatch[1]);
        const result = await checkTaskNow(id);
        sendOk(res, {
            task: result.task,
            hits: result.hits,
            monitors: getData().monitors,
            monitorHits: getData().monitorHits,
        });
        return true;
    }
    const monitorMatch = path.match(/^\/api\/monitors\/([^/]+)$/);
    if (monitorMatch && method === 'PATCH') {
        const id = decodeURIComponent(monitorMatch[1]);
        const body = await readJsonBody(req);
        const task = updateMonitorTask(id, body);
        sendOk(res, {
            task,
            monitors: getData().monitors,
            monitorHits: getData().monitorHits,
        });
        return true;
    }
    if (monitorMatch && method === 'DELETE') {
        const id = decodeURIComponent(monitorMatch[1]);
        deleteMonitorTask(id);
        sendOk(res, {
            monitors: getData().monitors,
            monitorHits: getData().monitorHits,
        });
        return true;
    }
    if (path === '/api/notify-test' && method === 'POST') {
        process.stdout.write(
            `@@NOTIFY@@${JSON.stringify({
                title: '12306 通知测试',
                body: '后台系统通知工作正常（来自 12306 查票）',
            })}\n`
        );
        sendOk(res, { printed: true });
        return true;
    }
    if (path === '/api/shutdown' && method === 'POST') {
        sendOk(res, { stopping: true });
        setTimeout(() => shutdown(serverRef!, 0), 120);
        return true;
    }
    sendError(res, 404, '接口不存在');
    return true;
}

let serverRef: ReturnType<typeof createServer> | null = null;

async function main() {
    initStore();
    initStations(getDataDir());
    configureMonitor({
        broadcast: broadCast,
        getClientCount: () => sseClients.size,
    });
    startMonitorScheduler();

    const server = createServer((req, res) => {
        void (async () => {
            try {
                if (!checkLocalRequest(req, res)) return;
                const method = (req.method || 'GET').toUpperCase();
                const url = new URL(req.url || '/', `http://127.0.0.1:${activePort}`);
                let path = url.pathname;
                if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
                if (path.startsWith('/api/')) {
                    await handleApi(req, res, url, method, path);
                    return;
                }
                if (method !== 'GET' && method !== 'HEAD') {
                    sendError(res, 405, '不支持的请求方法');
                    return;
                }
                if (path === '/' || path === '/index.html') {
                    const asset = ASSETS['/index.html'];
                    if (!asset) {
                        sendError(res, 500, '页面资源缺失');
                        return;
                    }
                    const html = renderHtml(asset.body);
                    res.writeHead(200, {
                        'Content-Type': 'text/html; charset=utf-8',
                        'Cache-Control': 'no-store',
                        'X-Content-Type-Options': 'nosniff',
                    });
                    res.end(method === 'HEAD' ? undefined : html);
                    return;
                }
                const asset = ASSETS[path];
                if (asset) {
                    res.writeHead(200, {
                        'Content-Type':
                            asset.type || contentTypeFor(path),
                        'Cache-Control': 'no-store',
                        'X-Content-Type-Options': 'nosniff',
                    });
                    res.end(method === 'HEAD' ? undefined : asset.body);
                    return;
                }
                if (path === '/favicon.ico') {
                    res.writeHead(204);
                    res.end();
                    return;
                }
                sendError(res, 404, '资源不存在');
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (!res.headersSent) {
                    sendError(res, 400, message);
                } else {
                    try {
                        res.end();
                    } catch {
                        // ignore
                    }
                }
            }
        })();
    });
    serverRef = server;

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
        });
    });
    const address = server.address() as AddressInfo;
    activePort = address.port;
    const url = `http://127.0.0.1:${activePort}/`;
    try {
        writeFileSync(
            runtimeFilePath(),
            JSON.stringify({
                url,
                port: activePort,
                token: TOKEN,
                pid: process.pid,
                startedAt: Date.now(),
            }),
            'utf8'
        );
    } catch (error) {
        console.error('写入 runtime.json 失败：', error);
    }
    process.stdout.write(
        `@@READY@@${JSON.stringify({ url, port: activePort, token: TOKEN })}\n`
    );
    console.error(`12306 查票本地服务已启动：${url}`);

    // 后台更新车站数据（不阻塞启动）
    if (shouldRefreshStations()) {
        setTimeout(async () => {
            try {
                const meta = await refreshStationsFromNetwork();
                broadCast('stations-updated', meta);
                console.error(
                    `车站数据已更新：${meta.count} 个车站（${new Date(meta.updatedAt).toLocaleString()}）`
                );
            } catch (error) {
                console.error(
                    '后台更新车站数据失败（继续使用本地数据）：',
                    error instanceof Error ? error.message : error
                );
            }
        }, 1200).unref();
    }
    if (process.env.APP_OPEN_BROWSER === '1') {
        // 可选：开发时用系统默认浏览器打开（Windows）
        import('node:child_process')
            .then(({ exec }) => exec(`start "" "${url}"`))
            .catch(() => undefined);
    }

    const cleanup = () => shutdown(server, 0);
    process.on('SIGINT', cleanup);
    process.on('SIGTERM', cleanup);
    process.on('beforeExit', () => {
        try {
            if (existsSync(runtimeFilePath())) unlinkSync(runtimeFilePath());
        } catch {
            // ignore
        }
    });
    saveStore();
}

main().catch((error) => {
    console.error('服务启动失败：', error);
    process.exit(1);
});
