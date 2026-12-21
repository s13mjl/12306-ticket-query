import { randomUUID } from 'node:crypto';
import {
    formatTicketStatus,
    getTodayShanghai,
    queryTickets,
    ticketStatusKind,
} from './api12306.js';
import { getData, saveStore } from './store.js';
import type {
    MonitorHit,
    MonitorSeatState,
    MonitorTask,
    StationRef,
    TriggerFlags,
} from './types.js';

type Broadcaster = (event: string, data: any) => void;
let broadcast: Broadcaster = () => {};
let getClientCount: () => number = () => 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let checking = false;
let started = false;

export function configureMonitor(options: {
    broadcast: Broadcaster;
    getClientCount: () => number;
}) {
    broadcast = options.broadcast;
    getClientCount = options.getClientCount;
}

function intervalMs(): number {
    return (getData().settings.refreshIntervalSec || 30) * 1000;
}

function scheduleNext() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
        try {
            await checkAllTasks();
        } catch (error) {
            console.error('监控轮询异常：', error instanceof Error ? error.message : error);
        }
        scheduleNext();
    }, intervalMs());
}

export function startMonitorScheduler() {
    if (started) {
        scheduleNext();
        return;
    }
    started = true;
    scheduleNext();
}

export function rescheduleMonitor() {
    if (!started) {
        startMonitorScheduler();
        return;
    }
    scheduleNext();
}

function normalizeTrainCodes(codes: any): string[] {
    if (!Array.isArray(codes)) return [];
    return Array.from(
        new Set(
            codes
                .map((c) => String(c || '').trim().toUpperCase())
                .filter((c) => /^[A-Z0-9]+$/.test(c))
        )
    ).slice(0, 50);
}

function normalizeSeats(seats: any): string[] {
    if (!Array.isArray(seats)) return [];
    return Array.from(
        new Set(seats.map((s) => String(s || '').trim()).filter(Boolean))
    ).slice(0, 30);
}

function normalizeTriggers(triggers: any): TriggerFlags {
    const result: TriggerFlags = {
        available: Boolean(triggers?.available),
        noneToAvailable: Boolean(triggers?.noneToAvailable),
        waitlist: Boolean(triggers?.waitlist),
    };
    if (!result.available && !result.noneToAvailable && !result.waitlist) {
        result.available = true;
    }
    return result;
}

export function refreshExpiredTasks(): boolean {
    const today = getTodayShanghai();
    const data = getData();
    let changed = false;
    for (const task of data.monitors) {
        if (task.date < today && !task.expired) {
            task.expired = true;
            task.enabled = false;
            changed = true;
        }
    }
    if (changed) {
        saveStore();
        broadcast('monitors-updated', {});
    }
    return changed;
}

async function checkTask(
    task: MonitorTask,
    options: { silent: boolean }
): Promise<{ task: MonitorTask; hits: MonitorHit[] }> {
    const hits: MonitorHit[] = [];
    const today = getTodayShanghai();
    if (task.date < today) {
        task.expired = true;
        task.enabled = false;
        saveStore();
        return { task, hits };
    }
    let tickets;
    try {
        const result = await queryTickets({
            date: task.date,
            from: task.from.code,
            to: task.to.code,
        });
        tickets = result.tickets;
    } catch (error) {
        task.lastCheckedAt = Date.now();
        task.lastError = error instanceof Error ? error.message : String(error);
        saveStore();
        return { task, hits };
    }
    const isBaseline = options.silent || !task.baselineDone;
    const trainCodeSet = new Set(task.trainCodes.map((c) => c.toUpperCase()));
    const seatSet = new Set(task.seats);
    const matchedTickets = trainCodeSet.size
        ? tickets.filter((t) => trainCodeSet.has(t.start_train_code.toUpperCase()))
        : tickets;
    const newState: Record<string, Record<string, MonitorSeatState>> = {};
    const data = getData();
    for (const ticket of matchedTickets) {
        const trainCode = ticket.start_train_code;
        const relevantSeats = ticket.prices.filter((p) =>
            seatSet.size ? seatSet.has(p.seat_name) : true
        );
        if (!relevantSeats.length) continue;
        if (!newState[trainCode]) newState[trainCode] = {};
        for (const price of relevantSeats) {
            const kind = ticketStatusKind(price.num);
            const current: MonitorSeatState = { num: String(price.num ?? ''), kind };
            newState[trainCode][price.seat_name] = current;
            if (isBaseline) continue;
            const prev = task.state?.[trainCode]?.[price.seat_name]?.kind;
            let trigger: MonitorHit['trigger'] | null = null;
            let triggerLabel = '';
            if (kind === 'available') {
                if (
                    task.triggers.noneToAvailable &&
                    prev === 'none'
                ) {
                    trigger = 'noneToAvailable';
                    triggerLabel = '无票变有票';
                } else if (task.triggers.available && prev !== 'available') {
                    trigger = 'available';
                    triggerLabel = '指定席别出现余票';
                }
            } else if (kind === 'waitlist') {
                if (task.triggers.waitlist && prev !== 'waitlist') {
                    trigger = 'waitlist';
                    triggerLabel = '出现候补';
                }
            }
            if (trigger) {
                const statusText = formatTicketStatus(price.num);
                const hit: MonitorHit = {
                    id: randomUUID(),
                    taskId: task.id,
                    createdAt: Date.now(),
                    from: task.from,
                    to: task.to,
                    date: task.date,
                    trainCode,
                    seatName: price.seat_name,
                    price: price.price,
                    num: String(price.num ?? ''),
                    statusText,
                    trigger,
                    triggerLabel,
                    message: `${trainCode} ${price.seat_name} ${statusText} ¥${price.price}（${task.from.name}→${task.to.name} ${task.date}）`,
                };
                hits.push(hit);
                task.hitCount += 1;
                data.monitorHits.unshift(hit);
                if (data.monitorHits.length > 200) {
                    data.monitorHits.length = 200;
                }
            }
        }
    }
    task.state = newState;
    task.baselineDone = true;
    task.lastCheckedAt = Date.now();
    task.lastError = null;
    task.lastSummary = matchedTickets.length
        ? `检测到 ${matchedTickets.length} 趟车次${hits.length ? `，命中 ${hits.length} 条` : '，暂无命中'}`
        : trainCodeSet.size
          ? '未查询到指定车次'
          : '暂无车次数据';
    saveStore();
    if (hits.length && !isBaseline) {
        for (const hit of hits) {
            broadcast('monitor-hit', hit);
        }
        broadcast('monitors-updated', {});
        if (getClientCount() === 0) {
            const lines = hits.slice(0, 4).map((h) => h.message);
            if (hits.length > 4) lines.push(`…另有 ${hits.length - 4} 条命中`);
            emitShellNotification(
                `12306 有票提醒（${hits.length} 条）`,
                lines.join('；')
            );
        }
    } else if (hits.length) {
        // 基线检查静默，不通知
    }
    return { task, hits };
}

function emitShellNotification(title: string, body: string) {
    const cleanTitle = title.replace(/[\r\n]+/g, ' ');
    const cleanBody = body.replace(/[\r\n]+/g, ' ');
    process.stdout.write(
        `@@NOTIFY@@${JSON.stringify({ title: cleanTitle, body: cleanBody })}\n`
    );
}

export async function checkAllTasks() {
    if (checking) return;
    checking = true;
    try {
        refreshExpiredTasks();
        const tasks = getData().monitors.filter((t) => t.enabled && !t.expired);
        for (const task of tasks) {
            await checkTask(task, { silent: false });
            if (tasks.length > 1) {
                await new Promise((r) => setTimeout(r, 120));
            }
        }
    } finally {
        checking = false;
    }
}

export type CreateMonitorInput = {
    from: StationRef;
    to: StationRef;
    date: string;
    trainCodes?: string[];
    seats?: string[];
    triggers?: Partial<TriggerFlags>;
};

export async function createMonitorTask(input: CreateMonitorInput): Promise<MonitorTask> {
    if (!input?.from?.code || !input?.to?.code) throw new Error('站点信息无效');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.date || ''))) {
        throw new Error('日期格式无效');
    }
    if (input.date < getTodayShanghai()) throw new Error('监控日期不能早于今天');
    const data = getData();
    const task: MonitorTask = {
        id: randomUUID(),
        createdAt: Date.now(),
        from: { code: input.from.code.toUpperCase(), name: input.from.name },
        to: { code: input.to.code.toUpperCase(), name: input.to.name },
        date: input.date,
        trainCodes: normalizeTrainCodes(input.trainCodes),
        seats: normalizeSeats(input.seats),
        triggers: normalizeTriggers(input.triggers),
        enabled: true,
        expired: false,
        baselineDone: false,
        state: {},
        lastCheckedAt: null,
        lastError: null,
        lastSummary: null,
        hitCount: 0,
    };
    data.monitors.unshift(task);
    saveStore();
    // 首次静默建立基线，避免刚添加就立刻推送重复提醒
    await checkTask(task, { silent: true });
    broadcast('monitors-updated', {});
    rescheduleMonitor();
    return task;
}

export function updateMonitorTask(
    id: string,
    patch: {
        enabled?: boolean;
        trainCodes?: string[];
        seats?: string[];
        triggers?: Partial<TriggerFlags>;
    }
): MonitorTask {
    const task = getData().monitors.find((t) => t.id === id);
    if (!task) throw new Error('监控任务不存在');
    if (patch.enabled !== undefined) {
        if (patch.enabled && task.expired) throw new Error('该监控已过期，无法继续启用');
        task.enabled = Boolean(patch.enabled);
    }
    if (patch.trainCodes !== undefined) task.trainCodes = normalizeTrainCodes(patch.trainCodes);
    if (patch.seats !== undefined) task.seats = normalizeSeats(patch.seats);
    if (patch.triggers !== undefined) task.triggers = normalizeTriggers(patch.triggers);
    saveStore();
    broadcast('monitors-updated', {});
    return task;
}

export function deleteMonitorTask(id: string) {
    const data = getData();
    const exists = data.monitors.some((t) => t.id === id);
    if (!exists) throw new Error('监控任务不存在');
    data.monitors = data.monitors.filter((t) => t.id !== id);
    data.monitorHits = data.monitorHits.filter((h) => h.taskId !== id);
    saveStore();
    broadcast('monitors-updated', {});
}

export function clearMonitorHits() {
    getData().monitorHits = [];
    saveStore();
    broadcast('monitors-updated', {});
}

export async function checkTaskNow(
    id: string
): Promise<{ task: MonitorTask; hits: MonitorHit[] }> {
    const task = getData().monitors.find((t) => t.id === id);
    if (!task) throw new Error('监控任务不存在');
    if (task.date < getTodayShanghai()) {
        task.expired = true;
        task.enabled = false;
        saveStore();
        broadcast('monitors-updated', {});
        throw new Error('该监控日期已过期');
    }
    const result = await checkTask(task, { silent: !task.baselineDone });
    broadcast('monitors-updated', {});
    return result;
}

export function isMonitorChecking(): boolean {
    return checking;
}
