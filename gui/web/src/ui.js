export function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    })[ch]);
}

export function money(value) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return '--';
    const num = Number(value);
    if (!num) return '--';
    return Number.isInteger(num) ? `¥${num}` : `¥${num.toFixed(1)}`;
}

export function seatInfo(num) {
    const v = String(num ?? '');
    if (/^\d+$/.test(v)) {
        const n = parseInt(v, 10);
        if (n <= 0) return { kind: 'no', short: '无', full: '无票', available: false };
        return {
            kind: n <= 10 ? 'few' : 'ok',
            short: String(n),
            full: `余${n}张`,
            available: true,
        };
    }
    if (v === '有' || v === '充足') {
        return { kind: 'ok', short: '有', full: '有票', available: true };
    }
    if (v === '候补') {
        return { kind: 'hou', short: '候补', full: '候补', available: false };
    }
    if (v === '未起售') {
        return { kind: 'presale', short: '未起售', full: '未起售', available: false };
    }
    if (v === '停售') {
        return { kind: 'no', short: '停售', full: '暂停发售', available: false };
    }
    return { kind: 'no', short: '无', full: '无票', available: false };
}

export function saleHintHtml(ticket, inline = false) {
    if (!ticket || (ticket.sale_state !== 'not_sale' && ticket.sale_state !== 'suspended')) return '';
    const text = ticket.sale_text || (ticket.sale_state === 'suspended' ? '暂停发售' : '未起售');
    const cls = `sale-hint${inline ? ' inline' : ''}${
        ticket.sale_state === 'suspended' ? ' suspended' : ''
    }`;
    const tag = inline ? 'span' : 'div';
    const tip = ticket.sale_at ? `${text}（${ticket.sale_at}）` : text;
    return `<${tag} class="${cls}" title="${esc(tip)}">${esc(text)}</${tag}>`;
}

export function statusTextOfSeat(num) {
    return seatInfo(num).full;
}

export function parseHhmmToMinutes(value) {
    if (!value) return null;
    const m = /^(\d{1,2}):(\d{2})/.exec(String(value).trim());
    if (!m) return null;
    const hours = Number(m[1]);
    const minutes = Number(m[2]);
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return hours * 60 + minutes;
}

/**
 * 精确到分钟的时段匹配，起止均包含边界。
 * 仅填起始：>= 起始；仅填结束：<= 结束；起始晚于结束按跨午夜区间处理。
 */
export function matchesClockRange(timeStr, fromStr, toStr) {
    const from = parseHhmmToMinutes(fromStr);
    const to = parseHhmmToMinutes(toStr);
    if (from === null && to === null) return true;
    const t = parseHhmmToMinutes(timeStr);
    if (t === null) return false;
    if (from !== null && to !== null) {
        if (from <= to) return t >= from && t <= to;
        return t >= from || t <= to;
    }
    if (from !== null) return t >= from;
    return t <= to;
}

/**
 * 解析总历时：支持 HH:mm（小时可超过 23）、x小时y分、以及纯数字小时（如 2.5）。
 */
export function parseDurationMinutes(value) {
    if (value === null || value === undefined) return null;
    const raw = String(value).trim();
    if (!raw) return null;
    let match = /^(\d{1,3}):(\d{1,2})$/.exec(raw);
    if (match) {
        const hours = Number(match[1]);
        const minutes = Number(match[2]);
        if (minutes > 59) return null;
        return hours * 60 + minutes;
    }
    match = /^(\d{1,3})\s*(?:小时|时)\s*(?:(\d{1,2})\s*分?)?$/.exec(raw);
    if (match) {
        const hours = Number(match[1]);
        const minutes = match[2] ? Number(match[2]) : 0;
        if (minutes > 59) return null;
        return hours * 60 + minutes;
    }
    match = /^(\d+(?:\.\d+)?)$/.exec(raw);
    if (match) {
        const hours = Number(match[1]);
        if (!Number.isFinite(hours)) return null;
        return Math.round(hours * 60);
    }
    return null;
}

export function normalizeDurationText(value) {
    const minutes = parseDurationMinutes(value);
    if (minutes === null || minutes < 0) return '';
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `${String(hours).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

/**
 * 总历时区间匹配，起止均包含边界；只填一端也可筛选；最短大于最长时无匹配。
 */
export function matchesDurationRange(durationStr, minStr, maxStr) {
    const min = parseDurationMinutes(minStr);
    const max = parseDurationMinutes(maxStr);
    if (min === null && max === null) return true;
    const duration = parseDurationMinutes(durationStr);
    if (duration === null) return false;
    if (min !== null && max !== null) {
        if (min > max) return false;
        return duration >= min && duration <= max;
    }
    if (min !== null) return duration >= min;
    return duration <= max;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function weekdayCN(dateStr) {
    if (!dateStr) return '';
    const d = new Date(`${dateStr}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return '';
    return WEEKDAYS[d.getUTCDay()];
}

export function shortDateCN(dateStr) {
    if (!dateStr) return '';
    return dateStr.slice(5);
}

export function dayLabel(dateStr, today) {
    if (!today) return dateStr;
    const t = new Date(`${today}T00:00:00Z`).getTime();
    const d = new Date(`${dateStr}T00:00:00Z`).getTime();
    const diff = Math.round((d - t) / 86400000);
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    if (diff === 2) return '后天';
    return weekdayCN(dateStr);
}

export function addDaysStr(dateStr, days) {
    const d = new Date(`${dateStr}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

export function fmtDateTime(ts) {
    if (!ts) return '--';
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function fmtTime(ts) {
    if (!ts) return '--';
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function fmtDateFull(ts) {
    if (!ts) return '--';
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function toast(message, type = 'info', options = {}) {
    const root = document.getElementById('banner-root');
    if (!root) return null;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    const title = options.title ? `<div class="t-title">${esc(options.title)}</div>` : '';
    el.innerHTML = `<div class="t-body">${title}${esc(message)}</div><button class="t-close" title="关闭">×</button>`;
    const remove = () => el.remove();
    el.querySelector('.t-close').addEventListener('click', remove);
    root.appendChild(el);
    while (root.children.length > 5) root.firstElementChild.remove();
    const timeout = options.timeout ?? (type === 'hit' ? 20000 : 6000);
    if (timeout > 0) setTimeout(remove, timeout);
    return el;
}

export function openModal({ title, bodyHtml, footerHtml = '', wide = false, onMount }) {
    const root = document.getElementById('modal-root');
    root.innerHTML = `
      <div class="modal-mask">
        <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
          <div class="modal-head"><span>${esc(title)}</span><button type="button" data-close title="关闭">×</button></div>
          <div class="modal-body">${bodyHtml}</div>
          ${footerHtml ? `<div class="modal-foot">${footerHtml}</div>` : ''}
        </div>
      </div>`;
    const mask = root.querySelector('.modal-mask');
    const modal = root.querySelector('.modal');
    const onKey = (e) => {
        if (e.key === 'Escape') close();
    };
    function close() {
        document.removeEventListener('keydown', onKey);
        if (root.contains(mask)) root.innerHTML = '';
    }
    mask.addEventListener('mousedown', (e) => {
        if (e.target === mask) close();
    });
    mask.querySelector('[data-close]').addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    if (onMount) onMount({ modal, close });
    return { modal, close };
}

export function confirmDialog(message, options = {}) {
    const { title = '确认操作', okText = '确定', danger = false } = options;
    return new Promise((resolve) => {
        openModal({
            title,
            bodyHtml: `<div style="font-size:13px;line-height:1.7;white-space:pre-wrap">${esc(message)}</div>`,
            footerHtml: `<button type="button" class="btn" data-cancel>取消</button><button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(okText)}</button>`,
            onMount({ modal, close }) {
                modal.querySelector('[data-cancel]').addEventListener('click', () => {
                    close();
                    resolve(false);
                });
                modal.querySelector('[data-ok]').addEventListener('click', () => {
                    close();
                    resolve(true);
                });
            },
        });
    });
}

export function csvCell(value) {
    const s = String(value ?? '');
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
}

export function toCsv(rows) {
    return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export async function saveTextFile(suggestedName, content, mime, types) {
    const blob = new Blob([content], { type: mime });
    if (typeof window.showSaveFilePicker === 'function') {
        try {
            const ext = suggestedName.includes('.') ? `.${suggestedName.split('.').pop()}` : '';
            const handle = await window.showSaveFilePicker({
                suggestedName,
                types: types || [
                    {
                        description: '文件',
                        accept: { [mime.split(';')[0]]: ext ? [ext] : [] },
                    },
                ],
            });
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            return true;
        } catch (error) {
            if (error && error.name === 'AbortError') return false;
            // 其他错误退回到普通下载
        }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = suggestedName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return true;
}

export const SEAT_ORDER = [
    '商务座',
    '特等座',
    '一等座',
    '优选一等座',
    '二等座',
    '二等包座',
    '高级软卧',
    '高级动卧',
    '软卧',
    '一等卧',
    '动卧',
    '硬卧',
    '二等卧',
    '软座',
    '硬座',
    '无座',
    '其他',
];

export function seatOrderIndex(name) {
    const idx = SEAT_ORDER.indexOf(name);
    return idx === -1 ? SEAT_ORDER.length : idx;
}

export function getSeatColumns(tickets) {
    const set = new Set();
    for (const ticket of tickets) {
        for (const price of ticket.prices || []) set.add(price.seat_name);
    }
    return Array.from(set).sort((a, b) => {
        const ia = seatOrderIndex(a);
        const ib = seatOrderIndex(b);
        if (ia !== ib) return ia - ib;
        return a.localeCompare(b, 'zh-CN');
    });
}

export function priceMapOf(ticket) {
    const map = new Map();
    for (const price of ticket.prices || []) {
        if (!map.has(price.seat_name)) map.set(price.seat_name, price);
    }
    return map;
}

export function seatSummaryOf(ticket) {
    return (ticket.prices || [])
        .map((p) => `${p.seat_name}:${money(p.price)}(${seatInfo(p.num).full})`)
        .join('; ');
}

export function buildBuyUrl(fromName, fromCode, toName, toCode, date, trainCode = '') {
    // 12306 的余票查询页按原始逗号拆分 fs/ts/flag，不能用 URLSearchParams（会把逗号编码成 %2C 导致站名无法解析、列表空白）
    const fs = `${encodeURIComponent(fromName)},${encodeURIComponent(fromCode)}`;
    const ts = `${encodeURIComponent(toName)},${encodeURIComponent(toCode)}`;
    // lx_train 是给浏览器扩展「12306 直达预订助手」用的辅助参数：12306 页面会忽略它，扩展据此自动点击该车次的「预订」
    const trainCodeText = String(trainCode || '').trim().toUpperCase();
    const trainParam = trainCodeText ? `&lx_train=${encodeURIComponent(trainCodeText)}` : '';
    return `https://kyfw.12306.cn/otn/leftTicket/init?linktypeid=dc&fs=${fs}&ts=${ts}&date=${encodeURIComponent(date)}&flag=N,N,Y${trainParam}`;
}

export function parseTrainCodesInput(value) {
    return Array.from(
        new Set(
            String(value || '')
                .toUpperCase()
                .split(/[\s,，、;；]+/)
                .map((s) => s.trim())
                .filter((s) => /^[A-Z0-9]+$/.test(s))
        )
    );
}

export function exportTickets(tickets, meta, format) {
    const from = meta.from?.name || '';
    const to = meta.to?.name || '';
    const date = meta.date || '';
    if (format === 'json') {
        const data = {
            exportedAt: new Date().toISOString(),
            date,
            from: meta.from,
            to: meta.to,
            tickets,
        };
        return { filename: `12306_tickets_${from}-${to}_${date}.json`, content: JSON.stringify(data, null, 2), mime: 'application/json', ext: '.json' };
    }
    const headers = ['车次', '出发站', '到达站', '出发日期', '发时', '到达日期', '到时', '历时', '特色标签', '席别票价余票'];
    const rows = [headers];
    for (const t of tickets) {
        rows.push([
            t.start_train_code,
            t.from_station || from,
            t.to_station || to,
            t.start_date || date,
            t.start_time,
            t.arrive_date,
            t.arrive_time,
            t.lishi,
            (t.dw_flag || []).join('&'),
            seatSummaryOf(t),
        ]);
    }
    return { filename: `12306_tickets_${from}-${to}_${date}.csv`, content: toCsv(rows), mime: 'text/csv', ext: '.csv' };
}

export function exportInterline(plans, meta, format) {
    const from = meta.from?.name || '';
    const to = meta.to?.name || '';
    const date = meta.date || '';
    const transferLabel = (p) => (p.same_train ? '同车换乘' : p.same_station ? '同站换乘' : '换站换乘');
    if (format === 'json') {
        const data = { exportedAt: new Date().toISOString(), date, from: meta.from, to: meta.to, middle: meta.middle, middles: meta.middles || [], plans };
        return { filename: `12306_interline_${from}-${to}_${date}.json`, content: JSON.stringify(data, null, 2), mime: 'application/json', ext: '.json' };
    }
    const headers = [
        '出发日期', '发时', '到达日期', '到时', '总历时', '出发站', '中转站', '到达站',
        '换乘类型', '换乘等待', '第一程车次', '第一程席别', '第二程车次', '第二程席别',
    ];
    const rows = [headers];
    for (const p of plans) {
        const legs = (p.ticketList || []).map((t) => `${t.start_train_code} ${t.start_date} ${t.start_time}-${t.arrive_time} ${seatSummaryOf(t)}`);
        rows.push([
            p.start_date, p.start_time, p.arrive_date, p.arrive_time, p.lishi,
            p.from_station_name, p.middle_station_name, p.end_station_name,
            transferLabel(p), p.wait_time,
            legs[0] || '', legs[0] || '', legs[1] || '', legs[1] || '',
        ]);
    }
    return { filename: `12306_interline_${from}-${to}_${date}.csv`, content: toCsv(rows), mime: 'text/csv', ext: '.csv' };
}

export async function downloadExportFile(result) {
    const types = result.ext === '.csv'
        ? [{ description: 'CSV 文件', accept: { 'text/csv': ['.csv'] } }]
        : [{ description: 'JSON 文件', accept: { 'application/json': ['.json'] } }];
    return saveTextFile(result.filename, result.content, result.mime, types);
}

let audioContext = null;
export function playBeep() {
    try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        audioContext = audioContext || new AC();
        if (audioContext.state === 'suspended') void audioContext.resume();
        const now = audioContext.currentTime;
        const notes = [
            [880, 0, 0.16],
            [1174.66, 0.2, 0.24],
        ];
        for (const [freq, delay, duration] of notes) {
            const osc = audioContext.createOscillator();
            const gain = audioContext.createGain();
            osc.type = 'sine';
            osc.frequency.value = freq;
            gain.gain.setValueAtTime(0.0001, now + delay);
            gain.gain.exponentialRampToValueAtTime(0.2, now + delay + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + duration);
            osc.connect(gain).connect(audioContext.destination);
            osc.start(now + delay);
            osc.stop(now + delay + duration + 0.03);
        }
    } catch {
        // 浏览器禁用音频时忽略
    }
}

let titleBlinkTimer = null;
let originalTitle = null;
export function startTitleBlink(label = '有票提醒') {
    stopTitleBlink();
    originalTitle = document.title;
    let on = false;
    titleBlinkTimer = setInterval(() => {
        on = !on;
        document.title = on ? `【${label}】- 12306 查票` : originalTitle;
    }, 800);
    document.title = `【${label}】- 12306 查票`;
    const stop = () => stopTitleBlink();
    window.addEventListener('focus', stop, { once: true });
    document.addEventListener('mousedown', stop, { once: true });
    setTimeout(stop, 15000);
}
export function stopTitleBlink() {
    if (titleBlinkTimer) {
        clearInterval(titleBlinkTimer);
        titleBlinkTimer = null;
    }
    if (originalTitle !== null) {
        document.title = originalTitle;
        originalTitle = null;
    }
}

export function setLoadingButton(btn, loading, loadingText, normalText) {
    if (!btn) return;
    btn.disabled = loading;
    btn.innerHTML = loading
        ? `<span class="spinner"></span>${esc(loadingText || '处理中…')}`
        : esc(normalText ?? btn.dataset.label ?? btn.textContent);
}

export function stationLabel(ref) {
    if (!ref) return '';
    return ref.name || ref.code || '';
}
