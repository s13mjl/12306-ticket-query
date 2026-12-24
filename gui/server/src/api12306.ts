import type {
    InterlineInfo,
    MultiTransferLeg,
    MultiTransferRoute,
    MultiTransferTransfer,
    Price,
    RouteStationInfo,
    SaleState,
    StationData,
    StationSummary,
    TicketInfo,
    TimetablePairTrain,
    TimetableStationTrain,
} from './types.js';
import { getStationsByCity, resolveStation, toSummary } from './stations.js';

const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const API_BASE = 'https://kyfw.12306.cn';
const SEARCH_API_BASE = 'https://search.12306.cn';
const LCQUERY_INIT_URL = 'https://kyfw.12306.cn/otn/lcQuery/init';
const TICKETS_QUERY_INIT_URL = 'https://kyfw.12306.cn/otn/leftTicket/init';
const MOBILE_BIGSCREEN_QUERY_URL =
    'https://mobile.12306.cn/wxxcx/wechat/bigScreen/queryTrainByStation';

const SEAT_TYPES: Record<string, { name: string; short: string }> = {
    '9': { name: '商务座', short: 'swz' },
    P: { name: '特等座', short: 'tz' },
    M: { name: '一等座', short: 'zy' },
    D: { name: '优选一等座', short: 'zy' },
    O: { name: '二等座', short: 'ze' },
    S: { name: '二等包座', short: 'ze' },
    '6': { name: '高级软卧', short: 'gr' },
    A: { name: '高级动卧', short: 'gr' },
    '4': { name: '软卧', short: 'rw' },
    I: { name: '一等卧', short: 'rw' },
    F: { name: '动卧', short: 'rw' },
    '3': { name: '硬卧', short: 'yw' },
    J: { name: '二等卧', short: 'yw' },
    '2': { name: '软座', short: 'rz' },
    '1': { name: '硬座', short: 'yz' },
    W: { name: '无座', short: 'wz' },
    WZ: { name: '无座', short: 'wz' },
    H: { name: '其他', short: 'qt' },
};

const DW_FLAGS = [
    '智能动车组',
    '复兴号',
    '静音车厢',
    '温馨动卧',
    '动感号',
    '支持选铺',
    '老年优惠',
];

const TRAIN_LETTER_PREFIXES = ['X', 'G', 'T', 'K', 'D', 'C', 'S', 'Z', 'N', 'V', 'Y'];
const byTrainLetter = (letter: string) => (t: TicketInfo | InterlineInfo) =>
    String(t.start_train_code || '').toUpperCase().startsWith(letter);

const TRAIN_FILTERS: Record<
    string,
    (ticketInfo: TicketInfo | InterlineInfo) => boolean
> = {
    X: byTrainLetter('X'),
    G: byTrainLetter('G'),
    T: byTrainLetter('T'),
    K: byTrainLetter('K'),
    D: byTrainLetter('D'),
    C: byTrainLetter('C'),
    S: byTrainLetter('S'),
    Z: byTrainLetter('Z'),
    N: byTrainLetter('N'),
    V: byTrainLetter('V'),
    Y: byTrainLetter('Y'),
    O: (t) =>
        !TRAIN_LETTER_PREFIXES.some((p) =>
            String(t.start_train_code || '').toUpperCase().startsWith(p)
        ),
    F: (t) => {
        if ('dw_flag' in t) return t.dw_flag.includes('复兴号');
        const first = t.ticketList[0];
        return first ? first.dw_flag.includes('复兴号') : false;
    },
    I: (t) => {
        if ('dw_flag' in t) return t.dw_flag.includes('智能动车组');
        const first = t.ticketList[0];
        return first ? first.dw_flag.includes('智能动车组') : false;
    },
};

export type TicketStatusKind = 'available' | 'waitlist' | 'none';

export function ticketStatusKind(num: string | undefined | null): TicketStatusKind {
    const value = String(num ?? '');
    if (/^\d+$/.test(value)) {
        return parseInt(value, 10) > 0 ? 'available' : 'none';
    }
    if (value === '有' || value === '充足') return 'available';
    if (value === '候补') return 'waitlist';
    return 'none';
}

export function formatTicketStatus(num: string | undefined | null): string {
    const value = String(num ?? '');
    if (/^\d+$/.test(value)) {
        const count = parseInt(value, 10);
        if (count === 0) return '无票';
        return `余${count}张`;
    }
    switch (value) {
        case '有':
        case '充足':
            return '有票';
        case '无':
        case '--':
        case '':
            return '无票';
        case '候补':
            return '候补';
        case '未起售':
            return '未起售';
        case '停售':
            return '暂停发售';
        default:
            return `${value}票`;
    }
}

export function getTodayShanghai(): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date());
}

function isValidDateStr(date: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const ms = Date.parse(date + 'T00:00:00Z');
    if (Number.isNaN(ms)) return false;
    return new Date(ms).toISOString().slice(0, 10) === date;
}

function addDays(date: string, days: number): string {
    const d = new Date(date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCookies(cookies: string[]): Record<string, string> {
    const record: Record<string, string> = {};
    for (const cookie of cookies) {
        const keyValuePart = cookie.split(';')[0];
        const eq = keyValuePart.indexOf('=');
        if (eq <= 0) continue;
        const key = keyValuePart.slice(0, eq).trim();
        const value = keyValuePart.slice(eq + 1).trim();
        if (key && value) record[key] = value;
    }
    return record;
}

function formatCookies(cookies: Record<string, string>): string {
    return Object.entries(cookies)
        .map(([key, value]) => `${key}=${value}`)
        .join('; ');
}

async function fetchText(
    url: string,
    params?: URLSearchParams,
    headers: Record<string, string> = {}
): Promise<string> {
    const fullUrl = params && params.toString() ? `${url}?${params.toString()}` : url;
    let response: Response;
    try {
        response = await fetch(fullUrl, {
            headers: { 'User-Agent': UA, ...headers },
            signal: AbortSignal.timeout(15000),
        });
    } catch (error) {
        throw new Error(
            `请求 12306 失败（${error instanceof Error ? error.message : '网络错误'}）`
        );
    }
    if (!response.ok) {
        throw new Error(`12306 请求失败（HTTP ${response.status}）`);
    }
    return response.text();
}

async function fetchJson<T>(
    url: string,
    params?: URLSearchParams,
    headers: Record<string, string> = {}
): Promise<T> {
    const text = await fetchText(url, params, headers);
    try {
        return JSON.parse(text) as T;
    } catch {
        if (text.includes('网络可能存在问题')) {
            throw new Error('12306 接口繁忙，请稍后再试');
        }
        throw new Error('12306 返回数据格式异常');
    }
}

let cookieCache: { cookies: Record<string, string>; expiresAt: number } | null = null;

async function getCookies(force = false): Promise<Record<string, string>> {
    if (!force && cookieCache && Date.now() < cookieCache.expiresAt) {
        return cookieCache.cookies;
    }
    const response = await fetch(TICKETS_QUERY_INIT_URL, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
        throw new Error(`获取 12306 会话失败（HTTP ${response.status}）`);
    }
    const setCookieHeaders =
        typeof response.headers.getSetCookie === 'function'
            ? response.headers.getSetCookie()
            : [];
    const cookies = parseCookies(setCookieHeaders);
    if (Object.keys(cookies).length === 0) {
        throw new Error('获取 12306 会话失败，请检查网络');
    }
    cookieCache = { cookies, expiresAt: Date.now() + 4 * 60 * 1000 };
    return cookies;
}

let ticketPathCache: { value: string; expiresAt: number } | null = null;
let lcPathCache: { value: string; expiresAt: number } | null = null;

async function getTicketQueryPath(): Promise<string> {
    if (ticketPathCache && Date.now() < ticketPathCache.expiresAt) {
        return ticketPathCache.value;
    }
    const html = await fetchText(TICKETS_QUERY_INIT_URL);
    const match = html.match(/ var CLeftTicketUrl = '(.+?)'/);
    if (!match) throw new Error('获取 12306 余票查询地址失败');
    ticketPathCache = { value: match[1], expiresAt: Date.now() + 30 * 60 * 1000 };
    return match[1];
}

async function getLCQueryPath(): Promise<string> {
    if (lcPathCache && Date.now() < lcPathCache.expiresAt) {
        return lcPathCache.value;
    }
    const html = await fetchText(LCQUERY_INIT_URL, undefined, {
        'Accept-Language':
            'zh-CN,zh;q=0.9,zh-TW;q=0.8,zh-HK;q=0.7,en-US;q=0.6,en;q=0.5',
    });
    const match = html.match(/ var lc_search_url = '(.+?)'/);
    if (!match) throw new Error('获取 12306 中转查询地址失败');
    lcPathCache = { value: match[1], expiresAt: Date.now() + 30 * 60 * 1000 };
    return match[1];
}

const TICKET_DATA_KEYS = [
    'secret_Sstr',
    'button_text_info',
    'train_no',
    'station_train_code',
    'start_station_telecode',
    'end_station_telecode',
    'from_station_telecode',
    'to_station_telecode',
    'start_time',
    'arrive_time',
    'lishi',
    'canWebBuy',
    'yp_info',
    'start_train_date',
    'train_seat_feature',
    'location_code',
    'from_station_no',
    'to_station_no',
    'is_support_card',
    'controlled_train_flag',
    'gg_num',
    'gr_num',
    'qt_num',
    'rw_num',
    'rz_num',
    'tz_num',
    'wz_num',
    'yb_num',
    'yw_num',
    'yz_num',
    'ze_num',
    'zy_num',
    'swz_num',
    'srrb_num',
    'yp_ex',
    'seat_types',
    'exchange_train_flag',
    'houbu_train_flag',
    'houbu_seat_limit',
    'yp_info_new',
    '40',
    '41',
    '42',
    '43',
    '44',
    '45',
    'dw_flag',
    '47',
    'stopcheckTime',
    'country_flag',
    'local_arrive_time',
    'local_start_time',
    '52',
    'bed_level_info',
    'seat_discount_info',
    'sale_time',
    '56',
] as const;

type TicketDataRaw = Record<string, string>;

function parseTicketsData(rawData: string[]): TicketDataRaw[] {
    const result: TicketDataRaw[] = [];
    for (const item of rawData) {
        const values = item.split('|');
        const entry: TicketDataRaw = {};
        TICKET_DATA_KEYS.forEach((key, index) => {
            entry[key] = values[index];
        });
        result.push(entry);
    }
    return result;
}

function extractLishi(allLishi: string): string {
    const match = allLishi.match(/(?:(\d+)小时)?(\d+?)分钟/);
    if (!match) throw new Error('历时格式解析失败');
    if (!match[1]) return `00:${String(match[2]).padStart(2, '0')}`;
    return `${match[1].padStart(2, '0')}:${String(match[2]).padStart(2, '0')}`;
}

function extractPrices(
    ypInfo: string,
    seatDiscountInfo: string,
    ticketData: Record<string, any>
): Price[] {
    const PRICE_STR_LENGTH = 10;
    const DISCOUNT_STR_LENGTH = 5;
    const prices: Price[] = [];
    const discounts: Record<string, number> = {};
    const discountStr = seatDiscountInfo || '';
    for (let i = 0; i < discountStr.length / DISCOUNT_STR_LENGTH; i++) {
        const part = discountStr.slice(
            i * DISCOUNT_STR_LENGTH,
            (i + 1) * DISCOUNT_STR_LENGTH
        );
        const value = parseInt(part.slice(1), 10);
        if (!Number.isNaN(value)) discounts[part[0]] = value;
    }
    const yp = ypInfo || '';
    for (let i = 0; i < yp.length / PRICE_STR_LENGTH; i++) {
        const priceStr = yp.slice(i * PRICE_STR_LENGTH, (i + 1) * PRICE_STR_LENGTH);
        if (priceStr.length < PRICE_STR_LENGTH) break;
        let seatTypeCode: string;
        if (parseInt(priceStr.slice(6, 10), 10) >= 3000) {
            seatTypeCode = 'W';
        } else if (!Object.keys(SEAT_TYPES).includes(priceStr[0])) {
            seatTypeCode = 'H';
        } else {
            seatTypeCode = priceStr[0];
        }
        const seatType = SEAT_TYPES[seatTypeCode];
        if (!seatType) continue;
        const price = parseInt(priceStr.slice(1, 6), 10) / 10;
        const discount = seatTypeCode in discounts ? discounts[seatTypeCode] : null;
        const num =
            ticketData[`${seatType.short}_num` as string] ?? '';
        prices.push({
            seat_name: seatType.name,
            short: seatType.short,
            seat_type_code: seatTypeCode,
            num: String(num ?? ''),
            price: Number.isNaN(price) ? 0 : price,
            discount,
        });
    }
    return prices;
}

function extractDWFlags(dwFlagStr: string): string[] {
    const list = (dwFlagStr || '').split('#');
    const result: string[] = [];
    if (list[0] === '5') result.push(DW_FLAGS[0]);
    if (list.length > 1 && list[1] === '1') result.push(DW_FLAGS[1]);
    if (list.length > 2) {
        if (list[2].startsWith('Q')) result.push(DW_FLAGS[2]);
        else if (list[2].startsWith('R')) result.push(DW_FLAGS[3]);
    }
    if (list.length > 5 && list[5] === 'D') result.push(DW_FLAGS[4]);
    if (list.length > 6 && list[6] !== 'z') result.push(DW_FLAGS[5]);
    if (list.length > 7 && list[7] !== 'z') result.push(DW_FLAGS[6]);
    return result;
}

function cleanStationName(name: string | undefined | null): string {
    return String(name ?? '').replace(/\s+/g, '');
}

function computeDates(
    startTrainDate: string | undefined,
    startTime: string,
    lishi: string,
    fallbackDate: string
): { start_date: string; arrive_date: string } {
    let baseDate = fallbackDate;
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(startTrainDate || '');
    if (m) {
        const candidate = `${m[1]}-${m[2]}-${m[3]}`;
        if (isValidDateStr(candidate)) baseDate = candidate;
    }
    const [sh, sm] = (startTime || '00:00').split(':').map((x) => parseInt(x, 10) || 0);
    const [lh, lm] = (lishi || '00:00').split(':').map((x) => parseInt(x, 10) || 0);
    const arrive = new Date(baseDate + 'T00:00:00Z');
    arrive.setUTCMinutes(arrive.getUTCMinutes() + sh * 60 + sm + lh * 60 + lm);
    return { start_date: baseDate, arrive_date: arrive.toISOString().slice(0, 10) };
}

type TicketSaleInfo = {
    sale_state: SaleState;
    sale_text: string;
    sale_at: string;
};

function parseSaleCompactDateTime(value: any): { at: string; clock: string } | null {
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(value ?? '').trim());
    if (!match) return null;
    const date = `${match[1]}-${match[2]}-${match[3]}`;
    if (!isValidDateStr(date)) return null;
    const hour = parseInt(match[4], 10);
    const minute = parseInt(match[5], 10);
    if (hour > 23 || minute > 59) return null;
    return { at: `${date} ${match[4]}:${match[5]}`, clock: `${match[4]}:${match[5]}` };
}

function cleanSaleButtonText(value: any): string {
    return String(value ?? '')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizeSaleButtonText(
    button: string,
    parsed: { clock: string } | null
): string {
    if (!button) return parsed ? `${parsed.clock}起售` : '未起售';
    if (!/起售/.test(button)) return button;
    const dateMatch = /(\d{1,2}月\d{1,2}日)/.exec(button);
    if (parsed) {
        return dateMatch ? `${dateMatch[1]} ${parsed.clock}起售` : `${parsed.clock}起售`;
    }
    return button.replace(
        /(\d{1,2})点(\d{1,2})?分?起售/g,
        (_all, hour: string, minute?: string) =>
            `${hour.padStart(2, '0')}:${minute ? minute.padStart(2, '0') : '00'}起售`
    );
}

// 12306 对未起售车次也会返回 houbu_train_flag=1，必须结合 canWebBuy / button_text_info / sale_time
// 先判断销售状态，否则这些车次的所有席别会被误标成“候补”。
function getTicketSaleInfo(ticketData: Record<string, any> | undefined): TicketSaleInfo {
    const data = ticketData || {};
    const canWebBuy = String(data.canWebBuy ?? '').trim();
    const button = cleanSaleButtonText(data.button_text_info);
    const buttonFlag = String(data['40'] ?? '').trim();
    const isNotBuy = canWebBuy === 'IS_TIME_NOT_BUY';
    const looksLikeSaleButton =
        /起售/.test(button) && (buttonFlag.startsWith('4@') || buttonFlag.startsWith('5@'));
    const looksLikeSuspended =
        /暂停发售|运行图调整|停售/.test(button) || buttonFlag.startsWith('2@');
    if (isNotBuy || looksLikeSaleButton) {
        if (looksLikeSuspended && !/起售/.test(button)) {
            return {
                sale_state: 'suspended',
                sale_text: button ? button.replace(/,/g, '，') : '暂停发售',
                sale_at: '',
            };
        }
        const parsed = parseSaleCompactDateTime(data.sale_time);
        return {
            sale_state: 'not_sale',
            sale_text: normalizeSaleButtonText(button, parsed),
            sale_at: parsed?.at || '',
        };
    }
    return { sale_state: 'onsale', sale_text: '', sale_at: '' };
}

// 12306 在 houbu_train_flag=1 时只给车次级“可候补”标记，售罄席别仍返回“无”；
// 除无座外，其余售罄席别都应显示为候补。未起售 / 暂停发售车次不允许进入候补判定。
function applyWaitlistStatus(prices: Price[], ticketData: Record<string, any> | undefined): void {
    if (String(ticketData?.houbu_train_flag ?? '') !== '1') return;
    for (const price of prices) {
        if (price.seat_name === '无座' || price.seat_type_code === 'W') continue;
        if (ticketStatusKind(price.num) === 'none') {
            price.num = '候补';
        }
    }
}

function applySaleStatus(
    prices: Price[],
    ticketData: Record<string, any> | undefined
): TicketSaleInfo {
    const info = getTicketSaleInfo(ticketData);
    if (info.sale_state === 'not_sale') {
        for (const price of prices) price.num = '未起售';
    } else if (info.sale_state === 'suspended') {
        for (const price of prices) price.num = '停售';
    } else {
        applyWaitlistStatus(prices, ticketData);
    }
    return info;
}

function parseTicketsInfo(
    ticketsData: TicketDataRaw[],
    map: Record<string, string>,
    fallbackDate: string,
    fallbackFrom?: string,
    fallbackTo?: string
): TicketInfo[] {
    const result: TicketInfo[] = [];
    for (const ticket of ticketsData) {
        const prices = extractPrices(
            ticket.yp_info_new || ticket.yp_info,
            ticket.seat_discount_info,
            ticket
        );
        const sale = applySaleStatus(prices, ticket);
        const dw_flag = extractDWFlags(ticket.dw_flag);
        const { start_date, arrive_date } = computeDates(
            ticket.start_train_date,
            ticket.start_time,
            ticket.lishi,
            fallbackDate
        );
        const fromName =
            cleanStationName(map[ticket.from_station_telecode]) ||
            fallbackFrom ||
            '';
        const toName =
            cleanStationName(map[ticket.to_station_telecode]) || fallbackTo || '';
        result.push({
            train_no: ticket.train_no,
            start_train_code: ticket.station_train_code,
            start_date,
            arrive_date,
            start_time: ticket.start_time,
            arrive_time: ticket.arrive_time,
            lishi: ticket.lishi,
            from_station: fromName,
            to_station: toName,
            from_station_telecode: ticket.from_station_telecode,
            to_station_telecode: ticket.to_station_telecode,
            prices,
            dw_flag,
            sale_state: sale.sale_state,
            sale_text: sale.sale_text,
            sale_at: sale.sale_at,
        });
    }
    return result;
}

export function filterTicketsInfo<T extends TicketInfo | InterlineInfo>(
    ticketsInfo: T[],
    trainFilterFlags = '',
    earliestStartTime = 0,
    latestStartTime = 24,
    sortFlag = '',
    sortReverse = false,
    limitedNum = 0
): T[] {
    let result: T[];
    if (!trainFilterFlags) {
        result = ticketsInfo;
    } else {
        result = [];
        for (const ticketInfo of ticketsInfo) {
            for (const filter of trainFilterFlags) {
                const fn = TRAIN_FILTERS[filter];
                if (fn && fn(ticketInfo)) {
                    result.push(ticketInfo);
                    break;
                }
            }
        }
    }
    result = result.filter((ticketInfo) => {
        const hour = parseInt((ticketInfo.start_time || '00:00').split(':')[0], 10);
        return hour >= earliestStartTime && hour < latestStartTime;
    });
    const comparators: Record<
        string,
        (a: TicketInfo | InterlineInfo, b: TicketInfo | InterlineInfo) => number
    > = {
        startTime: (a, b) => {
            const da = `${a.start_date} ${a.start_time}`;
            const db = `${b.start_date} ${b.start_time}`;
            return da.localeCompare(db);
        },
        arriveTime: (a, b) => {
            const da = `${a.arrive_date} ${a.arrive_time}`;
            const db = `${b.arrive_date} ${b.arrive_time}`;
            return da.localeCompare(db);
        },
        duration: (a, b) => (a.lishi || '').localeCompare(b.lishi || ''),
    };
    if (comparators[sortFlag]) {
        result.sort(comparators[sortFlag]);
        if (sortReverse) result.reverse();
    }
    if (limitedNum && limitedNum > 0) return result.slice(0, limitedNum);
    return result;
}

type LeftTicketsQueryResponse = {
    status?: boolean;
    messages?: string;
    data?: {
        result?: string[];
        map?: Record<string, string>;
        msg?: string;
        [key: string]: any;
    };
};

async function queryTicketsRaw(
    date: string,
    fromCode: string,
    toCode: string,
    fromName?: string,
    toName?: string
): Promise<TicketInfo[]> {
    const queryPath = await getTicketQueryPath();
    const cookies = await getCookies();
    const params = new URLSearchParams({
        'leftTicketDTO.train_date': date,
        'leftTicketDTO.from_station': fromCode,
        'leftTicketDTO.to_station': toCode,
        purpose_codes: 'ADULT',
    });
    const queryUrl = `${API_BASE}/otn/${queryPath}`;
    const response = await fetchJson<LeftTicketsQueryResponse>(queryUrl, params, {
        Cookie: formatCookies(cookies),
    });
    const result = response?.data?.result;
    if (!Array.isArray(result)) {
        const msg =
            response?.data?.msg ||
            response?.messages ||
            (typeof response?.data === 'string' ? response.data : '');
        throw new Error(`获取余票数据失败${msg ? '：' + msg : ''}`);
    }
    const ticketsData = parseTicketsData(result);
    return parseTicketsInfo(
        ticketsData,
        response.data?.map || {},
        date,
        fromName,
        toName
    );
}

export type TicketsQueryInput = {
    date: string;
    from: string;
    to: string;
    trainFilterFlags?: string;
    earliestStartTime?: number;
    latestStartTime?: number;
    sortFlag?: string;
    sortReverse?: boolean;
    limitedNum?: number;
};

export async function queryTickets(q: TicketsQueryInput) {
    const date = String(q.date || '').trim();
    if (!isValidDateStr(date)) throw new Error('日期格式应为 yyyy-MM-dd');
    if (date < getTodayShanghai()) throw new Error('查询日期不能早于今天');
    const fromStation = resolveStation(q.from);
    if (!fromStation) throw new Error(`未找到出发站：${q.from}`);
    const toStation = resolveStation(q.to);
    if (!toStation) throw new Error(`未找到到达站：${q.to}`);
    const tickets = await queryTicketsRaw(
        date,
        fromStation.station_code,
        toStation.station_code,
        cleanStationName(fromStation.station_name),
        cleanStationName(toStation.station_name)
    );
    const flags = String(q.trainFilterFlags || '');
    if (flags && !/^[XGTKDCSZNVYOFI]*$/.test(flags)) throw new Error('车次筛选参数无效');
    const filtered = filterTicketsInfo<TicketInfo>(
        tickets,
        flags,
        q.earliestStartTime ?? 0,
        q.latestStartTime ?? 24,
        q.sortFlag || '',
        Boolean(q.sortReverse),
        q.limitedNum ?? 0
    );
    return {
        date,
        from: toSummary(fromStation),
        to: toSummary(toStation),
        tickets: filtered,
        totalBeforeFilter: tickets.length,
    };
}

type InterlineQueryResponse = {
    status?: boolean;
    errorMsg?: string;
    data?:
        | string
        | {
              result_index?: number;
              can_query?: string;
              middleList?: any[];
              middleStationList?: string[];
              [key: string]: any;
          };
};

function parseInterlineTicketInfo(
    raw: any,
    fallbackDate: string
): TicketInfo {
    const prices = extractPrices(raw.yp_info, raw.seat_discount_info, raw);
    const sale = applySaleStatus(prices, raw);
    const lishi = raw.lishi || '00:00';
    const { start_date, arrive_date } = computeDates(
        raw.start_train_date || fallbackDate.replaceAll('-', ''),
        raw.start_time,
        lishi,
        fallbackDate
    );
    return {
        train_no: raw.train_no,
        start_train_code: raw.station_train_code,
        start_date,
        arrive_date,
        start_time: raw.start_time,
        arrive_time: raw.arrive_time,
        lishi,
        from_station: raw.from_station_name,
        to_station: raw.to_station_name,
        from_station_telecode: raw.from_station_telecode,
        to_station_telecode: raw.to_station_telecode,
        prices,
        dw_flag: extractDWFlags(raw.dw_flag),
        sale_state: sale.sale_state,
        sale_text: sale.sale_text,
        sale_at: sale.sale_at,
    };
}

function parseInterlinesInfo(interlineData: any[], fallbackDate: string): InterlineInfo[] {
    const result: InterlineInfo[] = [];
    for (const ticket of interlineData) {
        const fullList: any[] = Array.isArray(ticket.fullList) ? ticket.fullList : [];
        const ticketList = fullList.map((item) =>
            parseInterlineTicketInfo(item, ticket.train_date || fallbackDate)
        );
        if (ticketList.length === 0) continue;
        let lishi = '00:00';
        try {
            lishi = extractLishi(ticket.all_lishi || '');
        } catch {
            lishi = ticket.all_lishi || '00:00';
        }
        result.push({
            lishi,
            start_time: ticket.start_time,
            start_date: ticket.train_date || fallbackDate,
            middle_date: ticket.middle_date,
            arrive_date: ticket.arrive_date,
            arrive_time: ticket.arrive_time,
            from_station_code: ticket.from_station_code,
            from_station_name: ticket.from_station_name,
            middle_station_code: ticket.middle_station_code,
            middle_station_name: ticket.middle_station_name,
            end_station_code: ticket.end_station_code,
            end_station_name: ticket.end_station_name,
            start_train_code: ticketList[0].start_train_code,
            first_train_no: ticket.first_train_no,
            second_train_no: ticket.second_train_no,
            train_count: ticket.train_count ?? ticketList.length,
            ticketList,
            same_station: ticket.same_station === '0',
            same_train: ticket.same_train === 'Y',
            wait_time: ticket.wait_time || '',
        });
    }
    return result;
}

export type InterlineQueryInput = {
    date: string;
    from: string;
    to: string;
    middleStation?: string;
    middleStations?: string[];
    showWZ?: boolean;
    includeNoTicket?: boolean;
    strictMiddleStation?: boolean;
    strictFrom?: boolean;
    strictTo?: boolean;
    strictMiddle?: boolean;
    trainFilterFlags?: string;
    earliestStartTime?: number;
    latestStartTime?: number;
    sortFlag?: string;
    sortReverse?: boolean;
    limitedNum?: number;
};

function timeToEpochMinutes(dateStr: string, timeStr: string): number | null {
    if (!isValidDateStr(dateStr) || !/^\d{1,2}:\d{2}$/.test(String(timeStr || ''))) return null;
    const [hours, minutes] = String(timeStr).split(':').map((x) => parseInt(x, 10));
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return Math.floor(Date.parse(dateStr + 'T00:00:00Z') / 60000) + hours * 60 + minutes;
}

function minutesToHhmm(totalMinutes: number): string {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function formatWaitMinutes(totalMinutes: number): string {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours > 0 && minutes > 0) return `${hours}小时${minutes}分钟`;
    if (hours > 0) return `${hours}小时`;
    return `${minutes}分钟`;
}

function legHasAvailableSeat(leg: TicketInfo): boolean {
    return (leg.prices || []).some((price) => ticketStatusKind(price.num) === 'available');
}

function isFullyAvailablePlan(legs: TicketInfo[]): boolean {
    if (!legs.length) return false;
    return legs.every(legHasAvailableSeat);
}

function planFirstLegUnavailable(plan: InterlineInfo): boolean {
    const first = (plan.ticketList || [])[0];
    return Boolean(first) && !legHasAvailableSeat(first);
}

// 12306 官方按指定中转站查询时会带出同城其他站（如广州南）的方案，严格模式只保留所选中转站
function planMatchesMiddleStation(plan: InterlineInfo, station: StationData): boolean {
    const codeA = String(plan.middle_station_code || '').trim().toUpperCase();
    const codeB = String(station.station_code || '').trim().toUpperCase();
    if (codeA && codeB && codeA === codeB) return true;
    return cleanStationName(plan.middle_station_name) === cleanStationName(station.station_name);
}

function stationRefMatches(nameA: unknown, codeA: unknown, station: StationData): boolean {
    const code1 = String(codeA || '').trim().toUpperCase();
    const code2 = String(station.station_code || '').trim().toUpperCase();
    if (code1 && code2 && code1 === code2) return true;
    return cleanStationName(String(nameA || '')) === cleanStationName(station.station_name);
}

// 严格筛选-出发：第一程出发站必须与所选出发站一致
function planMatchesFromStation(plan: InterlineInfo, station: StationData): boolean {
    const first: Partial<TicketInfo> = (plan.ticketList || [])[0] || {};
    return stationRefMatches(
        first.from_station || plan.from_station_name,
        first.from_station_telecode || plan.from_station_code,
        station
    );
}

// 严格筛选-到达：最后一程到达站必须与所选到达站一致
function planMatchesToStation(plan: InterlineInfo, station: StationData): boolean {
    const legs = plan.ticketList || [];
    const last: Partial<TicketInfo> = legs[legs.length - 1] || {};
    return stationRefMatches(
        last.to_station || plan.end_station_name,
        last.to_station_telecode || plan.end_station_code,
        station
    );
}

function interlinePlanKey(plan: InterlineInfo): string {
    return (plan.ticketList || [])
        .map(
            (leg) =>
                `${leg.start_train_code}|${cleanStationName(leg.from_station)}|${cleanStationName(
                    leg.to_station
                )}|${leg.start_date}|${leg.start_time}|${leg.arrive_date}|${leg.arrive_time}`
        )
        .join(';');
}

function compareInterlinePlan(a: InterlineInfo, b: InterlineInfo): number {
    return (
        `${a.start_date} ${a.start_time}`.localeCompare(`${b.start_date} ${b.start_time}`) ||
        String(a.lishi).localeCompare(String(b.lishi))
    );
}

const FALLBACK_HUB_STATION_NAMES = [
    '广州南',
    '深圳北',
    '武汉',
    '郑州东',
    '北京西',
    '上海虹桥',
    '杭州东',
    '南京南',
    '长沙南',
    '成都东',
    '西安北',
    '重庆北',
];

const MAX_INTERLINE_HUBS = 4;
const MAX_GENERATED_PER_FIRST_LEG_GROUP = 80;
const MAX_OFFICIAL_INTERLINE_PLANS = 60;
const INTERLINE_LEG_CACHE_TTL = 3 * 60 * 1000;
const DISCOVERY_GAP_RAW = String(process.env.INTERLINE_DISCOVERY_GAP_MS ?? '').trim();
const DISCOVERY_GAP_ENV = DISCOVERY_GAP_RAW === '' ? Number.NaN : Number(DISCOVERY_GAP_RAW);
const DISCOVERY_REQUEST_GAP_MS =
    Number.isFinite(DISCOVERY_GAP_ENV) && DISCOVERY_GAP_ENV >= 0
        ? DISCOVERY_GAP_ENV
        : 1200;
const DISCOVERY_RETRY_DELAY_MS = 3000;
const DISCOVERY_MAX_CITIES = 16;
const DISCOVERY_RESULT_CACHE_TTL = 10 * 60 * 1000;

const interlineLegCache = new Map<string, { at: number; tickets: TicketInfo[] }>();

function interlineLegCacheKey(date: string, fromCode: string, toCode: string): string {
    return `${date}|${String(fromCode || '').toUpperCase()}|${String(toCode || '').toUpperCase()}`;
}

function getFreshInterlineLeg(
    date: string,
    fromCode: string,
    toCode: string
): TicketInfo[] | null {
    const cached = interlineLegCache.get(interlineLegCacheKey(date, fromCode, toCode));
    return cached && Date.now() - cached.at < INTERLINE_LEG_CACHE_TTL ? cached.tickets : null;
}

function storeInterlineLegCache(
    date: string,
    fromCode: string,
    toCode: string,
    tickets: TicketInfo[]
): void {
    const key = interlineLegCacheKey(date, fromCode, toCode);
    if (interlineLegCache.size >= 500) {
        const oldestKey = interlineLegCache.keys().next().value;
        if (oldestKey) interlineLegCache.delete(oldestKey);
    }
    interlineLegCache.delete(key);
    interlineLegCache.set(key, { at: Date.now(), tickets });
}

async function queryInterlineLegTickets(
    date: string,
    fromCode: string,
    toCode: string
): Promise<TicketInfo[]> {
    const cached = getFreshInterlineLeg(date, fromCode, toCode);
    if (cached) return cached;
    const tickets = await queryTicketsRaw(date, fromCode, toCode);
    storeInterlineLegCache(date, fromCode, toCode, tickets);
    return tickets;
}

async function fetchLCQueryPages(params: {
    queryUrl: string;
    cookies: string;
    baseParams: URLSearchParams;
}): Promise<{ items: any[]; hubStationCodes: string[] }> {
    let items: any[] = [];
    let hubStationCodes: string[] = [];
    const pageParams = new URLSearchParams(params.baseParams);
    let pages = 0;
    while (items.length < MAX_OFFICIAL_INTERLINE_PLANS && pages < 10) {
        pages++;
        const response = await fetchJson<InterlineQueryResponse>(params.queryUrl, pageParams, {
            Cookie: formatCookies(params.cookies),
        });
        // data 为空字符串或提示文本表示当天没有官方中转方案，交给后续自行拼接无票方案
        if (!response || typeof response.data === 'string' || !response.data) break;
        const list = Array.isArray(response.data.middleList) ? response.data.middleList : [];
        items = items.concat(list);
        if (Array.isArray(response.data.middleStationList)) {
            hubStationCodes = hubStationCodes.concat(response.data.middleStationList.filter(Boolean));
        }
        if (!list.length || response.data.can_query === 'N') break;
        const nextIndex = response.data.result_index;
        if (
            nextIndex === undefined ||
            nextIndex === null ||
            String(nextIndex) === pageParams.get('result_index')
        ) {
            break;
        }
        pageParams.set('result_index', String(nextIndex));
        if (pages < 10 && items.length < MAX_OFFICIAL_INTERLINE_PLANS) await sleep(100);
    }
    return { items, hubStationCodes };
}

async function fetchAdjacentHubStationCodes(params: {
    date: string;
    fromStation: StationData;
    toStation: StationData;
    queryUrl: string;
    cookies: string;
}): Promise<string[]> {
    const { date, fromStation, toStation, queryUrl, cookies } = params;
    const today = getTodayShanghai();
    const latest = addDays(today, 14);
    const probeDates = [1, -1, 2, -2, 3, -3, 7, -7]
        .map((offset) => addDays(date, offset))
        .filter((probeDate) => probeDate >= today && probeDate <= latest);
    for (const probeDate of probeDates) {
        try {
            const probeParams = new URLSearchParams({
                train_date: probeDate,
                from_station_telecode: fromStation.station_code,
                to_station_telecode: toStation.station_code,
                middle_station: '',
                result_index: '0',
                can_query: 'Y',
                isShowWZ: 'Y',
                purpose_codes: '00',
                channel: 'E',
            });
            const response = await fetchJson<InterlineQueryResponse>(queryUrl, probeParams, {
                Cookie: formatCookies(cookies),
            });
            if (response?.data && typeof response.data === 'object') {
                const list = (response.data.middleStationList || []).filter(Boolean);
                if (list.length) return list;
            }
        } catch {
            // 继续尝试其它相邻日期
        }
        await sleep(100);
    }
    return [];
}

function hubEntriesToStationCodes(
    entries: string[],
    fromStation: StationData,
    toStation: StationData
): string[] {
    const hubCodes: string[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
        const code = String(entry).split('#')[0].trim().toUpperCase();
        if (!code) continue;
        const station = resolveStation(code);
        if (!station) continue;
        if (
            station.station_code === fromStation.station_code ||
            station.station_code === toStation.station_code
        ) {
            continue;
        }
        const city = (station.city || '').trim();
        // 起终点同城但不同站（如 深圳北 -> 深圳坪山）也保留为独立候选
        const sameCityAsEndpoint =
            city && (city === fromStation.city || city === toStation.city);
        const key = sameCityAsEndpoint
            ? `station:${station.station_code}`
            : city
              ? `city:${city}`
              : `station:${station.station_code}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hubCodes.push(station.station_code);
    }
    return hubCodes;
}

function fallbackHubStationCodes(fromStation: StationData, toStation: StationData): string[] {
    const codes: string[] = [];
    for (const name of FALLBACK_HUB_STATION_NAMES) {
        const station = resolveStation(name);
        if (!station) continue;
        if (
            station.station_code === fromStation.station_code ||
            station.station_code === toStation.station_code
        ) {
            continue;
        }
        codes.push(station.station_code);
    }
    return codes;
}

function pickDiverseInterlinePlans(
    plans: InterlineInfo[],
    count: number,
    maxPerFirstTrain = 2
): InterlineInfo[] {
    const picked: InterlineInfo[] = [];
    const trainCounts = new Map<string, number>();
    for (const plan of plans) {
        if (picked.length >= count) break;
        const trainCode = String(plan.start_train_code || plan.first_train_no || '');
        const used = trainCounts.get(trainCode) || 0;
        if (used >= maxPerFirstTrain) continue;
        trainCounts.set(trainCode, used + 1);
        picked.push(plan);
    }
    return picked;
}

// 默认结果中同时保留“全有票”“第一程有票但后续候补”“第一程候补/无票”三类方案，
// 避免按时间截断后只剩一种；配额未用满时再按时间顺序补齐。
function selectInterlinePlans(
    plans: InterlineInfo[],
    limitedNum: number,
    includeNoTicket: boolean
): InterlineInfo[] {
    const sorted = plans.slice().sort(compareInterlinePlan);
    if (sorted.length <= limitedNum) return sorted;
    if (!includeNoTicket || limitedNum < 3) return sorted.slice(0, limitedNum);
    const firstUnavailable = sorted.filter(planFirstLegUnavailable);
    const firstAvailable = sorted.filter((plan) => !planFirstLegUnavailable(plan));
    const fullyAvailable = firstAvailable.filter((plan) =>
        isFullyAvailablePlan(plan.ticketList || [])
    );
    const partialAvailable = firstAvailable.filter(
        (plan) => !isFullyAvailablePlan(plan.ticketList || [])
    );
    if (!firstUnavailable.length || !firstAvailable.length) return sorted.slice(0, limitedNum);
    const buckets: Array<{ list: InterlineInfo[]; quota: number }> = [
        { list: firstUnavailable, quota: Math.ceil(limitedNum * 0.4) },
        { list: fullyAvailable, quota: Math.ceil(limitedNum * 0.3) },
        { list: partialAvailable, quota: Math.ceil(limitedNum * 0.3) },
    ];
    const picked: InterlineInfo[] = [];
    const pickedKeys = new Set<string>();
    for (const bucket of buckets) {
        if (!bucket.list.length || picked.length >= limitedNum) continue;
        const remaining = limitedNum - picked.length;
        for (const plan of pickDiverseInterlinePlans(
            bucket.list,
            Math.min(bucket.quota, remaining)
        )) {
            picked.push(plan);
            pickedKeys.add(interlinePlanKey(plan));
        }
    }
    // 先按每趟首程最多 2 个方案补齐，仍不足时再完全按时间顺序补齐
    for (const maxPerTrain of [2, Number.POSITIVE_INFINITY]) {
        if (picked.length >= limitedNum) break;
        const trainCounts = new Map<string, number>();
        for (const plan of picked) {
            const trainCode = String(plan.start_train_code || plan.first_train_no || '');
            trainCounts.set(trainCode, (trainCounts.get(trainCode) || 0) + 1);
        }
        for (const plan of sorted) {
            if (picked.length >= limitedNum) break;
            const key = interlinePlanKey(plan);
            if (pickedKeys.has(key)) continue;
            const trainCode = String(plan.start_train_code || plan.first_train_no || '');
            if ((trainCounts.get(trainCode) || 0) >= maxPerTrain) continue;
            picked.push(plan);
            pickedKeys.add(key);
            trainCounts.set(trainCode, (trainCounts.get(trainCode) || 0) + 1);
        }
    }
    return picked.sort(compareInterlinePlan);
}

// 12306 中转接口只返回每程都有票的方案；按中转城市用直达余票自行补齐“候补 / 无票”联程组合
async function generateSoldOutInterlinePlans(params: {
    date: string;
    fromStation: StationData;
    toStation: StationData;
    hubCodes: string[];
    showWZ: boolean;
    restrictHubStation?: StationData | null;
    includeAvailable?: boolean;
}): Promise<InterlineInfo[]> {
    const {
        date,
        fromStation,
        toStation,
        hubCodes,
        showWZ,
        restrictHubStation,
        includeAvailable = false,
    } = params;
    const generated: InterlineInfo[] = [];
    const seenKeys = new Set<string>();
    for (const hubCode of hubCodes.slice(0, MAX_INTERLINE_HUBS)) {
        let firstLegs: TicketInfo[] = [];
        let secondLegs: TicketInfo[] = [];
        try {
            [firstLegs, secondLegs] = await Promise.all([
                queryInterlineLegTickets(date, fromStation.station_code, hubCode),
                queryInterlineLegTickets(date, hubCode, toStation.station_code),
            ]);
        } catch {
            continue;
        }
        const secondByStation = new Map<string, { leg: TicketInfo; startEpoch: number }[]>();
        for (const leg of secondLegs) {
            const startEpoch = timeToEpochMinutes(leg.start_date, leg.start_time);
            if (startEpoch === null) continue;
            const key = `${leg.from_station_telecode || ''}|${cleanStationName(leg.from_station)}`;
            if (!secondByStation.has(key)) secondByStation.set(key, []);
            secondByStation.get(key)!.push({ leg, startEpoch });
        }
        for (const list of secondByStation.values()) {
            list.sort((a, b) => a.startEpoch - b.startEpoch);
        }
        for (const first of firstLegs) {
            const firstStart = timeToEpochMinutes(first.start_date, first.start_time);
            const firstArrive = timeToEpochMinutes(first.arrive_date, first.arrive_time);
            if (firstStart === null || firstArrive === null) continue;
            if (restrictHubStation) {
                const codeA = String(first.to_station_telecode || '').toUpperCase();
                const codeB = String(restrictHubStation.station_code || '').toUpperCase();
                const sameCode = codeA && codeB && codeA === codeB;
                const sameName =
                    cleanStationName(first.to_station) === cleanStationName(restrictHubStation.station_name);
                if (!sameCode && !sameName) continue;
            }
            const stationKey = `${first.to_station_telecode || ''}|${cleanStationName(first.to_station)}`;
            const candidates = secondByStation.get(stationKey);
            if (!candidates || !candidates.length) continue;
            for (const { leg: second, startEpoch: secondStart } of candidates) {
                const wait = secondStart - firstArrive;
                if (wait < 30 || wait > 6 * 60) continue;
                const secondArrive = timeToEpochMinutes(second.arrive_date, second.arrive_time);
                if (secondArrive === null || secondArrive <= secondStart) continue;
                const legs = [first, second];
                // 默认只补充含无票/候补程的方案；指定中转站时补全该站全部可行组合
                if (!includeAvailable && isFullyAvailablePlan(legs)) continue;
                if (!showWZ) {
                    const requiresNoSeatOnly = legs.some((leg) => {
                        const availableSeats = (leg.prices || []).filter(
                            (price) => ticketStatusKind(price.num) === 'available'
                        );
                        return (
                            availableSeats.length > 0 &&
                            availableSeats.every(
                                (price) => price.seat_name === '无座' || price.seat_type_code === 'W'
                            )
                        );
                    });
                    if (requiresNoSeatOnly) continue;
                }
                const totalMinutes = secondArrive - firstStart;
                if (totalMinutes <= 0) continue;
                const plan: InterlineInfo = {
                    lishi: minutesToHhmm(totalMinutes),
                    start_time: first.start_time,
                    start_date: first.start_date || date,
                    middle_date: second.start_date,
                    arrive_date: second.arrive_date,
                    arrive_time: second.arrive_time,
                    from_station_code: first.from_station_telecode || fromStation.station_code,
                    from_station_name: first.from_station,
                    middle_station_code: first.to_station_telecode || '',
                    middle_station_name: first.to_station,
                    end_station_code: second.to_station_telecode || toStation.station_code,
                    end_station_name: second.to_station,
                    start_train_code: first.start_train_code,
                    first_train_no: first.train_no,
                    second_train_no: second.train_no,
                    train_count: 2,
                    ticketList: legs,
                    same_station: true,
                    same_train: first.train_no === second.train_no,
                    wait_time: formatWaitMinutes(wait),
                };
                const key = interlinePlanKey(plan);
                if (seenKeys.has(key)) continue;
                seenKeys.add(key);
                generated.push(plan);
            }
        }
    }
    if (!generated.length) return [];
    generated.sort(compareInterlinePlan);
    // 两类各保留最早的一批，防止前半天的“第一程有票”组合把后半天“第一程候补”组合全部截掉
    const firstUnavailable = generated
        .filter(planFirstLegUnavailable)
        .slice(0, MAX_GENERATED_PER_FIRST_LEG_GROUP);
    const firstAvailable = generated
        .filter((plan) => !planFirstLegUnavailable(plan))
        .slice(0, MAX_GENERATED_PER_FIRST_LEG_GROUP);
    return [...firstUnavailable, ...firstAvailable].sort(compareInterlinePlan);
}

// 中转站可多选：接受车站代码/名称数组或逗号分隔字符串，兼容旧的单中转站参数
function resolveInterlineMiddleStations(list: unknown, fallback?: unknown): StationData[] {
    const raw: string[] = [];
    if (Array.isArray(list)) {
        for (const item of list) {
            const text = String(item ?? '').trim();
            if (text) raw.push(text);
        }
    } else if (typeof list === 'string' && list.trim()) {
        for (const item of list.split(',')) {
            const text = item.trim();
            if (text) raw.push(text);
        }
    }
    if (!raw.length && fallback !== undefined && fallback !== null && String(fallback).trim()) {
        raw.push(String(fallback).trim());
    }
    const stations: StationData[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        const station = resolveStation(item);
        if (!station) throw new Error(`未找到中转站：${item}`);
        if (seen.has(station.station_code)) continue;
        seen.add(station.station_code);
        stations.push(station);
    }
    return stations;
}

// 查询单个中转站（null 表示 12306 官方推荐）的中转方案
async function queryInterlineForMiddle(
    q: InterlineQueryInput,
    date: string,
    fromStation: StationData,
    toStation: StationData,
    middleStation: StationData | null
): Promise<InterlineInfo[]> {
    const flags = String(q.trainFilterFlags || '');
    const limitedNum = Math.min(30, Math.max(1, Number(q.limitedNum) || 10));
    const lcPath = await getLCQueryPath();
    const cookies = await getCookies();
    const queryUrl = `${API_BASE}${lcPath}`;
    const baseParams = new URLSearchParams({
        train_date: date,
        from_station_telecode: fromStation.station_code,
        to_station_telecode: toStation.station_code,
        middle_station: middleStation ? middleStation.station_code : '',
        result_index: '0',
        can_query: 'Y',
        isShowWZ: q.showWZ ? 'Y' : 'N',
        purpose_codes: '00',
        channel: 'E',
    });
    let pageResult: { items: any[]; hubStationCodes: string[] } = {
        items: [],
        hubStationCodes: [],
    };
    let officialError: Error | null = null;
    try {
        pageResult = await fetchLCQueryPages({
            queryUrl,
            cookies,
            baseParams,
        });
    } catch (error) {
        officialError = error instanceof Error ? error : new Error(String(error));
    }
    const plansRaw = parseInterlinesInfo(pageResult.items, date);
    let combined = filterTicketsInfo<InterlineInfo>(
        plansRaw,
        flags,
        q.earliestStartTime ?? 0,
        q.latestStartTime ?? 24,
        q.sortFlag || '',
        Boolean(q.sortReverse),
        0
    );
    if (q.includeNoTicket !== false || middleStation) {
        try {
            let hubCodes: string[] = [];
            if (middleStation) {
                hubCodes = [middleStation.station_code];
            } else {
                let entries = pageResult.hubStationCodes;
                if (!entries.length) {
                    entries = await fetchAdjacentHubStationCodes({
                        date,
                        fromStation,
                        toStation,
                        queryUrl,
                        cookies,
                    });
                }
                hubCodes = hubEntriesToStationCodes(entries, fromStation, toStation);
                if (!hubCodes.length) {
                    hubCodes = fallbackHubStationCodes(fromStation, toStation);
                }
            }
            if (hubCodes.length) {
                const generated = await generateSoldOutInterlinePlans({
                    date,
                    fromStation,
                    toStation,
                    hubCodes,
                    showWZ: Boolean(q.showWZ),
                    restrictHubStation: middleStation,
                    includeAvailable: Boolean(middleStation),
                });
                const usableGenerated =
                    q.includeNoTicket !== false
                        ? generated
                        : generated.filter((plan) =>
                              isFullyAvailablePlan(plan.ticketList || [])
                          );
                const filteredGenerated = filterTicketsInfo<InterlineInfo>(
                    usableGenerated,
                    flags,
                    q.earliestStartTime ?? 0,
                    q.latestStartTime ?? 24,
                    q.sortFlag || '',
                    Boolean(q.sortReverse),
                    0
                );
                const seen = new Set(combined.map(interlinePlanKey));
                for (const plan of filteredGenerated) {
                    const key = interlinePlanKey(plan);
                    if (seen.has(key)) continue;
                    seen.add(key);
                    combined.push(plan);
                }
            }
        } catch (error) {
            console.error(
                '生成无票中转方案失败（仅返回 12306 官方方案）：',
                error instanceof Error ? error.message : error
            );
        }
    }
    if (officialError && !combined.length) throw officialError;
    // 严格筛选要在按 limitedNum 截断之前做：开了严格筛选时返回的方案里不包含未通过筛选的，
    // 否则名额会被同城其它站等不符合条件的方案占掉，筛完之后就凑不满 N 条、容易遗漏
    let scoped = combined;
    if (q.strictFrom) {
        scoped = scoped.filter((plan) => planMatchesFromStation(plan, fromStation));
    }
    if (q.strictTo) {
        scoped = scoped.filter((plan) => planMatchesToStation(plan, toStation));
    }
    const strictMiddle = Boolean(middleStation) && (Boolean(q.strictMiddle) || Boolean(q.strictMiddleStation));
    if (strictMiddle && middleStation) {
        scoped = scoped.filter((plan) => planMatchesMiddleStation(plan, middleStation));
    }
    return selectInterlinePlans(scoped, limitedNum, q.includeNoTicket !== false);
}

export async function queryInterline(q: InterlineQueryInput) {
    const date = String(q.date || '').trim();
    if (!isValidDateStr(date)) throw new Error('日期格式应为 yyyy-MM-dd');
    if (date < getTodayShanghai()) throw new Error('查询日期不能早于今天');
    const fromStation = resolveStation(q.from);
    if (!fromStation) throw new Error(`未找到出发站：${q.from}`);
    const toStation = resolveStation(q.to);
    if (!toStation) throw new Error(`未找到到达站：${q.to}`);
    const middleStations = resolveInterlineMiddleStations(q.middleStations, q.middleStation);
    const flags = String(q.trainFilterFlags || '');
    if (flags && !/^[XGTKDCSZNVYOFI]*$/.test(flags)) throw new Error('车次筛选参数无效');
    const targets: (StationData | null)[] = middleStations.length ? middleStations : [null];
    const merged: InterlineInfo[] = [];
    const seenPlanKeys = new Set<string>();
    let lastError: Error | null = null;
    for (let i = 0; i < targets.length; i++) {
        try {
            const plans = await queryInterlineForMiddle(q, date, fromStation, toStation, targets[i]);
            for (const plan of plans) {
                const key = interlinePlanKey(plan);
                if (seenPlanKeys.has(key)) continue;
                seenPlanKeys.add(key);
                merged.push(plan);
            }
        } catch (error) {
            lastError = error instanceof Error ? error : new Error(String(error));
        }
        if (i < targets.length - 1) await sleep(200);
    }
    if (!merged.length && lastError) throw lastError;
    merged.sort(compareInterlinePlan);
    return {
        date,
        from: toSummary(fromStation),
        to: toSummary(toStation),
        middle: middleStations.length === 1 ? toSummary(middleStations[0]) : null,
        middles: middleStations.map(toSummary),
        plans: merged,
    };
}

type TrainSearchResponse = {
    status?: boolean;
    data?: { train_no: string; [key: string]: any }[];
    errorMsg?: string;
};

type RouteQueryResponse = {
    status?: boolean;
    data?: { data?: any[] };
    errorMsg?: string;
};

export async function queryRouteStations(trainCodeRaw: string, departDateRaw: string) {
    const trainCode = String(trainCodeRaw || '').trim().toUpperCase();
    const departDate = String(departDateRaw || '').trim();
    if (!trainCode) throw new Error('请输入车次号');
    if (!isValidDateStr(departDate)) throw new Error('日期格式应为 yyyy-MM-dd');
    const searchParams = new URLSearchParams({
        keyword: trainCode,
        date: departDate.replaceAll('-', ''),
    });
    const searchResponse = await fetchJson<TrainSearchResponse>(
        `${SEARCH_API_BASE}/search/v1/train/search`,
        searchParams
    );
    if (!searchResponse?.data || searchResponse.data.length === 0) {
        throw new Error('未查询到对应车次');
    }
    const searchData = searchResponse.data[0];
    const queryParams = new URLSearchParams({
        'leftTicketDTO.train_no': searchData.train_no,
        'leftTicketDTO.train_date': departDate,
        rand_code: '',
    });
    const cookies = await getCookies();
    const queryResponse = await fetchJson<RouteQueryResponse>(
        `${API_BASE}/otn/queryTrainInfo/query`,
        queryParams,
        { Cookie: formatCookies(cookies) }
    );
    const routeStationsData = queryResponse?.data?.data;
    if (!Array.isArray(routeStationsData) || routeStationsData.length === 0) {
        throw new Error('未查询到相关车次经停信息');
    }
    const stations: RouteStationInfo[] = routeStationsData.map((item: any, index: number) => {
        if (index === 0) {
            return {
                train_class_name: item.train_class_name,
                service_type: item.service_type,
                end_station_name: item.end_station_name,
                station_name: item.station_name,
                station_train_code: item.station_train_code,
                arrive_time: item.arrive_time,
                start_time: item.start_time,
                lishi: item.running_time,
                arrive_day_str: item.arrive_day_str,
            };
        }
        return {
            station_name: item.station_name,
            station_train_code: item.station_train_code,
            arrive_time: item.arrive_time,
            start_time: item.start_time,
            lishi: item.running_time,
            arrive_day_str: item.arrive_day_str,
        };
    });
    return {
        trainCode: searchData.station_train_code || trainCode,
        date: departDate,
        fromStation: searchData.from_station,
        toStation: searchData.to_station,
        stations,
    };
}

type MobileBigScreenResponse = {
    status?: boolean;
    errorMsg?: string;
    noLogin?: string;
    data?: any[];
};

async function fetchMobilePostForm<T>(url: string, form: URLSearchParams): Promise<T> {
    let response: Response;
    try {
        response = await fetch(url, {
            method: 'POST',
            headers: {
                'User-Agent':
                    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.44 NetType/WIFI Language/zh_CN',
                Referer: 'https://mobile.12306.cn/',
                Origin: 'https://mobile.12306.cn',
                Accept: 'application/json, text/plain, */*',
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            },
            body: form.toString(),
            signal: AbortSignal.timeout(15000),
        });
    } catch (error) {
        throw new Error(
            `请求 12306 失败（${error instanceof Error ? error.message : '网络错误'}）`
        );
    }
    if (!response.ok) {
        throw new Error(`12306 请求失败（HTTP ${response.status}）`);
    }
    const text = await response.text();
    try {
        return JSON.parse(text) as T;
    } catch {
        throw new Error('12306 返回数据格式异常');
    }
}

function normalizeClockTime(value: any): string {
    const raw = String(value ?? '').trim();
    const match = /^(\d{1,2}):(\d{2})$/.exec(raw);
    if (!match) return '';
    const hour = parseInt(match[1], 10);
    const minute = parseInt(match[2], 10);
    if (hour > 23 || minute > 59) return '';
    return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

function normalizeDurationText(value: any): string {
    const raw = String(value ?? '').trim();
    const match = /^(\d{1,3}):(\d{2})$/.exec(raw);
    if (!match) return '';
    const minute = parseInt(match[2], 10);
    if (minute > 59) return '';
    return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function yyyymmddToUtcDay(value: any): number | null {
    const raw = String(value ?? '').trim();
    const match = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
    if (!match) return null;
    const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isFinite(time) ? Math.floor(time / 86400000) : null;
}

function formatPlatformNo(value: any): string {
    return [...new Set(String(value ?? '').split('#').map((item) => item.trim()).filter(Boolean))].join(
        ' / '
    );
}

function parseStopoverMinutes(value: any): number | null {
    const raw = String(value ?? '').trim();
    if (!/^\d+$/.test(raw)) return null;
    const minutes = parseInt(raw, 10);
    return minutes > 0 ? minutes : null;
}

// 12306 微信小程序车站车次大屏：返回所选日期经过该站的完整车次（含始发/终到与到发时间）
async function queryStationTimetable(
    date: string,
    station: StationData
): Promise<TimetableStationTrain[]> {
    const yyyymmdd = date.replaceAll('-', '');
    const form = new URLSearchParams({
        train_start_date: yyyymmdd,
        train_station_code: station.station_code,
    });
    const response = await fetchMobilePostForm<MobileBigScreenResponse>(
        MOBILE_BIGSCREEN_QUERY_URL,
        form
    );
    if (!response?.status) {
        throw new Error(
            response?.errorMsg
                ? `查询车站时刻表失败：${response.errorMsg}`
                : '查询车站时刻表失败'
        );
    }
    const list = Array.isArray(response.data) ? response.data : [];
    const stationName = cleanStationName(station.station_name);
    const trains: TimetableStationTrain[] = [];
    const seen = new Set<string>();
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const stationDate = String(item.station_train_date || '').trim();
        if (stationDate && stationDate !== yyyymmdd) continue;
        const trainCode = String(item.station_train_code || '').trim();
        if (!trainCode) continue;
        const currentStation = cleanStationName(item.station_name) || stationName;
        const originStation =
            cleanStationName(item.start_station_name) ||
            cleanStationName(resolveStation(String(item.start_station_telecode || ''))?.station_name) ||
            String(item.start_station_telecode || '');
        const destinationStation =
            cleanStationName(item.end_station_name) ||
            cleanStationName(resolveStation(String(item.end_station_telecode || ''))?.station_name) ||
            String(item.end_station_telecode || '');
        const rawArrive = String(item.arrive_time ?? '').trim();
        const rawStart = String(item.start_time ?? '').trim();
        const arriveClock = normalizeClockTime(rawArrive);
        const startClock = normalizeClockTime(rawStart);
        const isOrigin =
            (originStation && currentStation === originStation) ||
            !arriveClock ||
            rawArrive === '----' ||
            rawArrive === '--';
        const isTerminal =
            (destinationStation && currentStation === destinationStation) ||
            !startClock ||
            rawStart === '----' ||
            rawStart === '--';
        const arriveTime = isOrigin ? '' : arriveClock;
        const startTime = isTerminal ? '' : startClock;
        if (!arriveTime && !startTime) continue;
        const originDepartClock = normalizeClockTime(item.start_start_time);
        const destinationArriveClock = normalizeClockTime(item.end_arrive_time);
        const originDepartTime = originDepartClock || (isOrigin ? startClock : '');
        const destinationArriveTime = destinationArriveClock || (isTerminal ? arriveClock : '');
        const stationDay = yyyymmddToUtcDay(stationDate || yyyymmdd);
        const originDay = yyyymmddToUtcDay(item.start_train_date);
        const startDayDiffFromApi = Number(item.start_day_diff);
        let stationOffsetFromOrigin: number | null = null;
        if (stationDay !== null && originDay !== null) {
            stationOffsetFromOrigin = stationDay - originDay;
        } else if (Number.isFinite(startDayDiffFromApi)) {
            stationOffsetFromOrigin = startDayDiffFromApi;
        }
        const originDepartDayOffset =
            stationOffsetFromOrigin !== null
                ? stationOffsetFromOrigin === 0
                    ? 0
                    : -stationOffsetFromOrigin
                : null;
        let destinationArriveDayOffset: number | null = null;
        if (stationOffsetFromOrigin !== null) {
            const arriveDayDiffFromApi = Number(item.arrive_day_diff);
            let destOffsetFromOrigin = stationOffsetFromOrigin;
            if (isTerminal && Number.isFinite(arriveDayDiffFromApi)) {
                destOffsetFromOrigin = arriveDayDiffFromApi;
            } else {
                const departureClockForCompare = startClock || originDepartClock || '';
                if (
                    departureClockForCompare &&
                    destinationArriveTime &&
                    destinationArriveTime <= departureClockForCompare
                ) {
                    destOffsetFromOrigin += 1;
                }
            }
            destinationArriveDayOffset = destOffsetFromOrigin - stationOffsetFromOrigin;
        }
        const trainNo = String(item.train_no || '').trim();
        const key = `${trainNo}|${trainCode}|${arriveTime}|${startTime}`;
        if (seen.has(key)) continue;
        seen.add(key);
        trains.push({
            train_code: trainCode,
            train_no: trainNo,
            train_class_name: String(item.train_class_name || '').trim(),
            origin_station: originStation,
            destination_station: destinationStation,
            arrive_time: arriveTime,
            start_time: startTime,
            origin_depart_time: originDepartTime,
            origin_depart_day_offset: originDepartDayOffset,
            destination_arrive_time: destinationArriveTime,
            destination_arrive_day_offset: destinationArriveDayOffset,
            is_origin: isOrigin,
            is_terminal: isTerminal,
            stopover_minutes:
                isOrigin || isTerminal ? null : parseStopoverMinutes(item.stopover_time),
            platform: formatPlatformNo(item.platform_no),
        });
    }
    trains.sort((a, b) => {
        const timeA = a.arrive_time || a.start_time || '99:99';
        const timeB = b.arrive_time || b.start_time || '99:99';
        return timeA.localeCompare(timeB) || a.train_code.localeCompare(b.train_code);
    });
    return trains;
}

type RawCityTrain = {
    train_code: string;
    train_no: string;
    from_station: string;
    from_station_code: string;
    to_station: string;
    to_station_code: string;
    origin_station: string;
    destination_station: string;
    start_time: string;
    arrive_time: string;
    lishi: string;
    min_price: number | null;
};

// 单程最低价：优先有票席别的最低价；没有有票席别时退回任意有价席别的最低价
function lowestLegPrice(prices: Price[]): number | null {
    const valid = prices
        .map((p) => ({ price: Number(p.price), num: p.num }))
        .filter((p) => Number.isFinite(p.price) && p.price > 0);
    if (!valid.length) return null;
    const available = valid.filter((p) => ticketStatusKind(p.num) === 'available');
    const pool = available.length ? available : valid;
    return Math.round(Math.min(...pool.map((p) => p.price)) * 10) / 10;
}

// 12306 余票查询会按城市范围返回多个车站，这里保留实际上下车站，由调用方按需精确筛选
async function queryCityTrainRows(
    date: string,
    fromCode: string,
    toCode: string
): Promise<RawCityTrain[]> {
    const queryPath = await getTicketQueryPath();
    const cookies = await getCookies();
    const params = new URLSearchParams({
        'leftTicketDTO.train_date': date,
        'leftTicketDTO.from_station': fromCode,
        'leftTicketDTO.to_station': toCode,
        purpose_codes: 'ADULT',
    });
    const queryUrl = `${API_BASE}/otn/${queryPath}`;
    const response = await fetchJson<LeftTicketsQueryResponse>(queryUrl, params, {
        Cookie: formatCookies(cookies),
    });
    const rawResult = response?.data?.result;
    if (!Array.isArray(rawResult)) {
        const msg =
            response?.data?.msg ||
            response?.messages ||
            (typeof response?.data === 'string' ? response.data : '');
        throw new Error(`获取 12306 时刻表失败${msg ? '：' + msg : ''}`);
    }
    const map = response.data?.map || {};
    const ticketsData = parseTicketsData(rawResult);
    const rows: RawCityTrain[] = [];
    const seen = new Set<string>();
    for (const ticket of ticketsData) {
        const trainCode = String(ticket.station_train_code || '').trim();
        if (!trainCode) continue;
        const startTime = normalizeClockTime(ticket.start_time);
        const arriveTime = normalizeClockTime(ticket.arrive_time);
        if (!startTime || !arriveTime) continue;
        let lishi = normalizeDurationText(ticket.lishi);
        if (!lishi) {
            const [sh, sm] = startTime.split(':').map((x) => parseInt(x, 10));
            const [ah, am] = arriveTime.split(':').map((x) => parseInt(x, 10));
            let diff = ah * 60 + am - (sh * 60 + sm);
            if (diff < 0) diff += 24 * 60;
            lishi = minutesToHhmm(diff);
        }
        const fromStationCode = String(ticket.from_station_telecode || '').trim().toUpperCase();
        const toStationCode = String(ticket.to_station_telecode || '').trim().toUpperCase();
        const originCode = String(ticket.start_station_telecode || '').trim().toUpperCase();
        const destinationCode = String(ticket.end_station_telecode || '').trim().toUpperCase();
        const actualFromName =
            cleanStationName(map[fromStationCode]) ||
            cleanStationName(resolveStation(fromStationCode)?.station_name) ||
            fromStationCode;
        const actualToName =
            cleanStationName(map[toStationCode]) ||
            cleanStationName(resolveStation(toStationCode)?.station_name) ||
            toStationCode;
        if (!actualFromName || !actualToName || actualFromName === actualToName) continue;
        const originStation =
            cleanStationName(map[originCode]) ||
            cleanStationName(resolveStation(originCode)?.station_name) ||
            originCode;
        const destinationStation =
            cleanStationName(map[destinationCode]) ||
            cleanStationName(resolveStation(destinationCode)?.station_name) ||
            destinationCode;
        const trainNo = String(ticket.train_no || '').trim();
        const key = `${trainCode}|${trainNo}|${actualFromName}|${actualToName}|${startTime}|${arriveTime}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const prices = extractPrices(
            ticket.yp_info_new || ticket.yp_info,
            ticket.seat_discount_info,
            ticket
        );
        applySaleStatus(prices, ticket);
        rows.push({
            train_code: trainCode,
            train_no: trainNo,
            from_station: actualFromName,
            from_station_code: fromStationCode,
            to_station: actualToName,
            to_station_code: toStationCode,
            origin_station: originStation,
            destination_station: destinationStation,
            start_time: startTime,
            arrive_time: arriveTime,
            lishi,
            min_price: lowestLegPrice(prices),
        });
    }
    return rows;
}

// 站站时刻表：复用 12306 余票查询（不按余票过滤），仅保留实际上/下车站与所选站名一致的车次
async function queryStationPairTimetable(
    date: string,
    fromStation: StationData,
    toStation: StationData
): Promise<TimetablePairTrain[]> {
    const rows = await queryCityTrainRows(date, fromStation.station_code, toStation.station_code);
    const fromName = cleanStationName(fromStation.station_name);
    const toName = cleanStationName(toStation.station_name);
    const trains: TimetablePairTrain[] = [];
    for (const row of rows) {
        if (
            cleanStationName(row.from_station) !== fromName ||
            cleanStationName(row.to_station) !== toName
        ) {
            continue;
        }
        const { arrive_date } = computeDates(
            date.replaceAll('-', ''),
            row.start_time,
            row.lishi,
            date
        );
        trains.push({
            train_code: row.train_code,
            train_no: row.train_no,
            from_station: row.from_station,
            from_station_code: row.from_station_code,
            to_station: row.to_station,
            to_station_code: row.to_station_code,
            origin_station: row.origin_station,
            destination_station: row.destination_station,
            start_date: date,
            start_time: row.start_time,
            arrive_date,
            arrive_time: row.arrive_time,
            lishi: row.lishi,
        });
    }
    trains.sort(
        (a, b) =>
            `${a.start_date} ${a.start_time}`.localeCompare(`${b.start_date} ${b.start_time}`) ||
            a.lishi.localeCompare(b.lishi) ||
            a.train_code.localeCompare(b.train_code)
    );
    return trains;
}

export type TimetableQueryInput = {
    mode?: string;
    date: string;
    trainCode?: string;
    station?: string;
    from?: string;
    to?: string;
};

export async function queryTimetable(q: TimetableQueryInput) {
    const mode = String(q.mode || 'train');
    if (!['train', 'station', 'stationPair'].includes(mode)) {
        throw new Error('查询方式无效');
    }
    const date = String(q.date || '').trim();
    if (!isValidDateStr(date)) throw new Error('日期格式应为 yyyy-MM-dd');
    const today = getTodayShanghai();
    if (date < today) throw new Error('查询日期不能早于今天');
    if (date > addDays(today, 14)) throw new Error('查询日期超出预售期（最多可查 15 天内）');
    if (mode === 'train') {
        const result = await queryRouteStations(String(q.trainCode || ''), date);
        return { mode, ...result };
    }
    if (mode === 'station') {
        const station = resolveStation(String(q.station || '').trim());
        if (!station) {
            throw new Error(q.station ? `未找到车站：${q.station}` : '请选择车站');
        }
        const trains = await queryStationTimetable(date, station);
        return {
            mode,
            date,
            station: toSummary(station),
            total: trains.length,
            trains,
        };
    }
    const from = resolveStation(String(q.from || '').trim());
    if (!from) throw new Error(q.from ? `未找到出发站：${q.from}` : '请选择出发站');
    const to = resolveStation(String(q.to || '').trim());
    if (!to) throw new Error(q.to ? `未找到到达站：${q.to}` : '请选择到达站');
    if (from.station_code === to.station_code) throw new Error('出发站和到达站不能相同');
    const trains = await queryStationPairTimetable(date, from, to);
    return {
        mode,
        date,
        from: toSummary(from),
        to: toSummary(to),
        total: trains.length,
        trains,
    };
}

const MULTI_TRANSFER_MAX_LEGS = 6;
const MULTI_TRANSFER_TARGET_MIN_LEGS = 3;
const MULTI_TRANSFER_MAX_QUERIES = 36;
const MULTI_TRANSFER_MAX_STATES_PER_LEVEL = 24;
const MULTI_TRANSFER_MAX_TOTAL_STATES = 160;
const MULTI_TRANSFER_MAX_ROUTES = 40;
const MULTI_TRANSFER_MAX_ROUTES_PER_TRANSFER = 8;
const MULTI_TRANSFER_CACHE_TTL = 3 * 60 * 1000;

const MULTI_TRANSFER_MAJOR_CITIES = new Set([
    '北京',
    '上海',
    '广州',
    '深圳',
    '成都',
    '重庆',
    '西安',
    '武汉',
    '长沙',
    '郑州',
    '南京',
    '杭州',
    '合肥',
    '济南',
    '青岛',
    '天津',
    '石家庄',
    '太原',
    '沈阳',
    '大连',
    '长春',
    '哈尔滨',
    '兰州',
    '乌鲁木齐',
    '昆明',
    '贵阳',
    '南宁',
    '福州',
    '厦门',
    '南昌',
    '海口',
    '三亚',
    '呼和浩特',
    '银川',
    '西宁',
    '佛山',
    '东莞',
    '珠海',
    '惠州',
    '香港',
    '汕头',
    '潮州',
    '泉州',
    '温州',
    '宁波',
    '无锡',
    '苏州',
    '常州',
    '徐州',
    '洛阳',
    '桂林',
]);

const MULTI_TRANSFER_FALLBACK_CITIES = [
    '广州',
    '深圳',
    '佛山',
    '东莞',
    '长沙',
    '武汉',
    '郑州',
    '南京',
    '杭州',
    '上海',
    '福州',
    '厦门',
    '南昌',
    '汕头',
    '潮州',
    '桂林',
    '昆明',
];

const multiStationScreenCache = new Map<string, { at: number; rows: any[] }>();
const multiCityTrainCache = new Map<string, { at: number; rows: RawCityTrain[] }>();

async function fetchMultiStationBoardRows(date: string, stationCode: string): Promise<any[]> {
    const key = `${date}|${stationCode}`;
    const cached = multiStationScreenCache.get(key);
    if (cached && Date.now() - cached.at < MULTI_TRANSFER_CACHE_TTL) return cached.rows;
    const form = new URLSearchParams({
        train_start_date: date.replaceAll('-', ''),
        train_station_code: stationCode,
    });
    const response = await fetchMobilePostForm<MobileBigScreenResponse>(
        MOBILE_BIGSCREEN_QUERY_URL,
        form
    );
    if (!response?.status) {
        throw new Error(response?.errorMsg || '查询车站车次失败');
    }
    const rows = Array.isArray(response.data) ? response.data : [];
    if (multiStationScreenCache.size > 120) multiStationScreenCache.clear();
    multiStationScreenCache.set(key, { at: Date.now(), rows });
    return rows;
}

function multiCityWeights(rows: any[]): Map<string, number> {
    const weights = new Map<string, number>();
    for (const row of rows) {
        for (const rawName of [row?.start_station_name, row?.end_station_name]) {
            const name = cleanStationName(rawName);
            if (!name) continue;
            const station = resolveStation(name);
            const city = (station?.city || '').trim();
            if (!city) continue;
            weights.set(city, (weights.get(city) || 0) + 1);
        }
    }
    return weights;
}

function parseDurationMinutesValue(value: string): number | null {
    const normalized = normalizeDurationText(value);
    if (!normalized) return null;
    const [hours, minutes] = normalized.split(':').map((x) => parseInt(x, 10));
    return hours * 60 + minutes;
}

type MultiEdge = RawCityTrain & {
    start_date: string;
    arrive_date: string;
    depAbs: number;
    arrAbs: number;
    waitFromPrev: number;
    sameTrainFromPrev: boolean;
};

type MultiSearchState = {
    legs: MultiEdge[];
    currentName: string;
    currentCode: string;
    arrivalAbs: number;
    visited: string[];
};

type MultiSearchContext = {
    queryCount: number;
    successfulQueries: number;
    lastError: Error | null;
};

async function fetchMultiCityRows(
    date: string,
    fromCode: string,
    toCode: string,
    ctx: MultiSearchContext
): Promise<RawCityTrain[] | null> {
    const key = `${date}|${fromCode}|${toCode}`;
    const cached = multiCityTrainCache.get(key);
    if (cached && Date.now() - cached.at < MULTI_TRANSFER_CACHE_TTL) return cached.rows;
    if (ctx.queryCount >= MULTI_TRANSFER_MAX_QUERIES) return null;
    ctx.queryCount++;
    let lastError: Error | null = null;
    const retryDelays = [0, 250, 600];
    for (let attempt = 0; attempt < retryDelays.length; attempt++) {
        try {
            if (retryDelays[attempt] > 0) await sleep(retryDelays[attempt]);
            const rows = await queryCityTrainRows(date, fromCode, toCode);
            if (multiCityTrainCache.size > 320) {
                const oldestKey = multiCityTrainCache.keys().next().value;
                if (oldestKey) multiCityTrainCache.delete(oldestKey);
            }
            // 刷新缓存顺序，避免常用城市对过早被淘汰
            multiCityTrainCache.delete(key);
            multiCityTrainCache.set(key, { at: Date.now(), rows });
            ctx.successfulQueries++;
            return rows;
        } catch (error) {
            lastError = error instanceof Error ? error : new Error(String(error));
        }
    }
    if (lastError) ctx.lastError = lastError;
    return [];
}

function multiIsSameTrainConnection(prev: MultiEdge, next: RawCityTrain): boolean {
    return (
        prev.train_no === next.train_no &&
        cleanStationName(prev.to_station) === cleanStationName(next.from_station)
    );
}

function multiEdgeFeasible(
    state: MultiSearchState,
    edge: MultiEdge,
    minTransferMinutes: number,
    maxTransferMinutes: number
): boolean {
    if (!state.legs.length) return true;
    const prev = state.legs[state.legs.length - 1];
    const wait = edge.depAbs - prev.arrAbs;
    if (multiIsSameTrainConnection(prev, edge)) return wait >= 0;
    return wait >= minTransferMinutes && wait <= maxTransferMinutes;
}

function clockToMinutes(clock: string): number | null {
    const [hour, minute] = String(clock || '')
        .split(':')
        .map((x) => parseInt(x, 10));
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
    return hour * 60 + minute;
}

// 与前端 matchesClockRange 一致：起止均含边界，起始晚于结束按跨午夜处理
function clockWithinRange(clockText: string, fromClock: string, toClock: string): boolean {
    const from = clockToMinutes(fromClock);
    const to = clockToMinutes(toClock);
    if (from === null && to === null) return true;
    const value = clockToMinutes(normalizeClockTime(clockText));
    if (value === null) return false;
    if (from !== null && to !== null) {
        if (from <= to) return value >= from && value <= to;
        return value >= from || value <= to;
    }
    if (from !== null) return value >= from;
    return value <= to;
}

function multiBuildEdge(
    raw: RawCityTrain,
    offset: number,
    baseDate: string
): MultiEdge | null {
    const depMin = (() => {
        const clock = normalizeClockTime(raw.start_time);
        if (!clock) return null;
        const [h, m] = clock.split(':').map((x) => parseInt(x, 10));
        return h * 60 + m;
    })();
    const lishiMin = parseDurationMinutesValue(raw.lishi);
    if (depMin === null || lishiMin === null) return null;
    const depAbs = offset * 1440 + depMin;
    const arrAbs = depAbs + lishiMin;
    return {
        ...raw,
        start_date: addDays(baseDate, offset),
        arrive_date: addDays(baseDate, Math.floor(arrAbs / 1440)),
        depAbs,
        arrAbs,
        waitFromPrev: 0,
        sameTrainFromPrev: false,
    };
}

function multiCandidateOffsets(
    state: MultiSearchState,
    baseDate: string,
    minTransferMinutes: number,
    maxDate: string
): number[] {
    if (!state.legs.length) return [0];
    const baseOffset = Math.floor(state.arrivalAbs / 1440);
    const localMinutes = state.arrivalAbs % 1440;
    const offsets = new Set<number>([baseOffset]);
    if (localMinutes + minTransferMinutes >= 1440) {
        offsets.add(Math.floor((state.arrivalAbs + minTransferMinutes) / 1440));
    }
    if (localMinutes >= 22 * 60) offsets.add(baseOffset + 1);
    return [...offsets]
        .filter((offset) => offset >= 0 && offset <= 2 && addDays(baseDate, offset) <= maxDate)
        .sort((a, b) => a - b);
}

function multiStateFromCode(state: MultiSearchState, fallbackCode = ''): string {
    if (!state.legs.length) return state.currentCode || fallbackCode;
    const station = resolveStation(state.currentName);
    const city = (station?.city || '').trim();
    const rep = city ? resolveStation(city) : null;
    return rep?.station_code || state.currentCode || fallbackCode;
}

function multiOutputRoute(legs: MultiEdge[]): MultiTransferRoute {
    const transfers: MultiTransferTransfer[] = [];
    for (let i = 1; i < legs.length; i++) {
        const prev = legs[i - 1];
        const cur = legs[i];
        transfers.push({
            station: cleanStationName(cur.from_station),
            station_code: cur.from_station_code,
            arrive_date: prev.arrive_date,
            arrive_time: prev.arrive_time,
            depart_date: cur.start_date,
            depart_time: cur.start_time,
            wait_minutes: cur.waitFromPrev,
            same_train: cur.sameTrainFromPrev,
        });
    }
    const first = legs[0];
    const last = legs[legs.length - 1];
    const totalMinutes = last.arrAbs - first.depAbs;
    const legPrices = legs.map((leg) => (typeof leg.min_price === 'number' ? leg.min_price : null));
    const totalMinPrice =
        legPrices.length && legPrices.every((price): price is number => price !== null)
            ? roundPrice(legPrices.reduce((sum, price) => sum + price, 0))
            : null;
    return {
        legs: legs.map((leg) => ({
            train_code: leg.train_code,
            train_no: leg.train_no,
            from_station: cleanStationName(leg.from_station),
            from_station_code: leg.from_station_code,
            to_station: cleanStationName(leg.to_station),
            to_station_code: leg.to_station_code,
            origin_station: leg.origin_station,
            destination_station: leg.destination_station,
            start_date: leg.start_date,
            start_time: leg.start_time,
            arrive_date: leg.arrive_date,
            arrive_time: leg.arrive_time,
            lishi: leg.lishi,
            min_price: typeof leg.min_price === 'number' ? leg.min_price : null,
        })),
        transfers,
        transfer_count: transfers.length,
        start_date: first.start_date,
        start_time: first.start_time,
        arrive_date: last.arrive_date,
        arrive_time: last.arrive_time,
        total_minutes: totalMinutes,
        total_lishi: minutesToHhmm(totalMinutes),
        total_wait_minutes: transfers.reduce((sum, item) => sum + item.wait_minutes, 0),
        total_min_price: totalMinPrice,
    };
}

export type MultiTransferQueryInput = {
    date: string;
    from: string;
    to: string;
    minTransferMinutes?: number;
    maxTransferMinutes?: number;
    startFrom?: string;
    startTo?: string;
    arriveFrom?: string;
    arriveTo?: string;
};

const DEFAULT_MAX_TRANSFER_MINUTES = 240;
const MAX_TRANSFER_UPPER_LIMIT = 1440;

export async function queryMultiTransferRoutes(q: MultiTransferQueryInput) {
    const date = String(q.date || '').trim();
    if (!isValidDateStr(date)) throw new Error('日期格式应为 yyyy-MM-dd');
    const today = getTodayShanghai();
    if (date < today) throw new Error('查询日期不能早于今天');
    const maxDate = addDays(today, 14);
    if (date > maxDate) throw new Error('查询日期超出预售期（最多可查 15 天内）');
    const fromStation = resolveStation(String(q.from || '').trim());
    if (!fromStation) throw new Error(q.from ? `未找到出发站：${q.from}` : '请选择出发站');
    const toStation = resolveStation(String(q.to || '').trim());
    if (!toStation) throw new Error(q.to ? `未找到到达站：${q.to}` : '请选择到达站');
    if (fromStation.station_code === toStation.station_code) {
        throw new Error('出发站和到达站不能相同');
    }
    const rawMinTransfer =
        q.minTransferMinutes === undefined ||
        q.minTransferMinutes === null ||
        String(q.minTransferMinutes).trim() === ''
            ? 20
            : Number(q.minTransferMinutes);
    const minTransferMinutes = Number.isFinite(rawMinTransfer)
        ? Math.min(600, Math.max(0, Math.round(rawMinTransfer)))
        : 20;
    const rawMaxTransfer =
        q.maxTransferMinutes === undefined ||
        q.maxTransferMinutes === null ||
        String(q.maxTransferMinutes).trim() === ''
            ? DEFAULT_MAX_TRANSFER_MINUTES
            : Number(q.maxTransferMinutes);
    const parsedMaxTransfer = Number.isFinite(rawMaxTransfer)
        ? Math.min(MAX_TRANSFER_UPPER_LIMIT, Math.max(0, Math.round(rawMaxTransfer)))
        : DEFAULT_MAX_TRANSFER_MINUTES;
    const maxTransferMinutes = Math.max(parsedMaxTransfer, minTransferMinutes);
    // 出发/到达时间范围参与搜索，而不是只过滤已生成的最早一批路线
    const startFrom = normalizeClockTime(q.startFrom || '');
    const startTo = normalizeClockTime(q.startTo || '');
    const arriveFrom = normalizeClockTime(q.arriveFrom || '');
    const arriveTo = normalizeClockTime(q.arriveTo || '');
    const originName = cleanStationName(fromStation.station_name);
    const destName = cleanStationName(toStation.station_name);
    const originCity = (fromStation.city || '').trim();
    const destCity = (toStation.city || '').trim();

    const [originScreenResult, destScreenResult] = await Promise.allSettled([
        fetchMultiStationBoardRows(date, fromStation.station_code),
        fetchMultiStationBoardRows(date, toStation.station_code),
    ]);
    const originRows =
        originScreenResult.status === 'fulfilled' ? originScreenResult.value : [];
    const destRows = destScreenResult.status === 'fulfilled' ? destScreenResult.value : [];

    const originWeights = multiCityWeights(originRows);
    const destWeights = multiCityWeights(destRows);
    const originCities = [...originWeights.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([city]) => city);
    const destCities = [...destWeights.entries()]
        .sort(
            (a, b) =>
                b[1] +
                (MULTI_TRANSFER_MAJOR_CITIES.has(b[0]) ? 4 : 0) -
                (a[1] + (MULTI_TRANSFER_MAJOR_CITIES.has(a[0]) ? 4 : 0))
        )
        .map(([city]) => city);

    const hubCityOrder: string[] = [];
    for (const city of [
        destCity,
        ...destCities,
        ...originCities,
        ...MULTI_TRANSFER_FALLBACK_CITIES,
    ]) {
        if (city && !hubCityOrder.includes(city)) hubCityOrder.push(city);
    }
    const hubReps: Array<{ city: string; rep: StationData }> = [];
    for (const city of hubCityOrder) {
        const rep = resolveStation(city);
        if (!rep) continue;
        if (hubReps.some((item) => item.rep.station_code === rep.station_code)) continue;
        hubReps.push({ city, rep });
    }
    const originHubCityOrder: string[] = [];
    for (const city of [
        ...originCities,
        destCity,
        originCity,
        ...MULTI_TRANSFER_FALLBACK_CITIES,
    ]) {
        if (city && !originHubCityOrder.includes(city)) originHubCityOrder.push(city);
    }
    const originHubReps: Array<{ city: string; rep: StationData }> = [];
    for (const city of originHubCityOrder) {
        const rep = resolveStation(city);
        if (!rep) continue;
        if (originHubReps.some((item) => item.rep.station_code === rep.station_code)) continue;
        originHubReps.push({ city, rep });
        if (originHubReps.length >= 4) break;
    }

    const ctx: MultiSearchContext = {
        queryCount: 0,
        successfulQueries: 0,
        lastError: null,
    };
    const seenPaths = new Set<string>([originName]);
    let frontier: MultiSearchState[] = [
        {
            legs: [],
            currentName: originName,
            currentCode: fromStation.station_code,
            arrivalAbs: 0,
            visited: [originName],
        },
    ];
    const routes: MultiTransferRoute[] = [];
    const transferCounts = new Map<number, number>();
    let totalStates = 0;

    for (
        let depth = 0;
        depth < MULTI_TRANSFER_MAX_LEGS &&
        frontier.length > 0 &&
        routes.length < MULTI_TRANSFER_MAX_ROUTES;
        depth++
    ) {
        frontier.sort(
            (a, b) => (a.legs.length ? a.arrivalAbs : 0) - (b.legs.length ? b.arrivalAbs : 0)
        );
        const nextFrontier: MultiSearchState[] = [];
        for (const state of frontier) {
            if (
                totalStates >= MULTI_TRANSFER_MAX_TOTAL_STATES ||
                routes.length >= MULTI_TRANSFER_MAX_ROUTES
            ) {
                break;
            }
            totalStates++;
            const visitedSet = new Set(state.visited);
            const fromCode = multiStateFromCode(state, fromStation.station_code);
            const offsets = multiCandidateOffsets(state, date, minTransferMinutes, maxDate);

            // 直达目的地（至少 2 次中转）
            if (
                state.legs.length + 1 >= MULTI_TRANSFER_TARGET_MIN_LEGS &&
                state.legs.length + 1 <= MULTI_TRANSFER_MAX_LEGS
            ) {
                for (const offset of offsets) {
                    const rows = await fetchMultiCityRows(
                        addDays(date, offset),
                        fromCode,
                        toStation.station_code,
                        ctx
                    );
                    if (rows === null) break;
                    const candidates = rows
                        .filter(
                            (row) =>
                                cleanStationName(row.from_station) === state.currentName &&
                                cleanStationName(row.to_station) === destName
                        )
                        .map((row) => multiBuildEdge(row, offset, date))
                        .filter((row): row is MultiEdge => Boolean(row))
                        .filter((edge) =>
                            multiEdgeFeasible(state, edge, minTransferMinutes, maxTransferMinutes)
                        )
                        .filter((edge) =>
                            clockWithinRange(edge.arrive_time, arriveFrom, arriveTo)
                        )
                        .sort((a, b) => a.depAbs - b.depAbs || a.arrAbs - b.arrAbs);
                    if (!candidates.length) continue;
                    const edge = candidates[0];
                    const prev = state.legs[state.legs.length - 1];
                    const sameTrain = multiIsSameTrainConnection(prev, edge);
                    const wait = edge.depAbs - prev.arrAbs;
                    const legs = [
                        ...state.legs,
                        { ...edge, waitFromPrev: wait, sameTrainFromPrev: sameTrain },
                    ];
                    const pathKey = [
                        originName,
                        ...legs.map((leg) => cleanStationName(leg.to_station)),
                    ].join('>');
                    if (seenPaths.has(pathKey)) break;
                    const transferCount = legs.length - 1;
                    const used = transferCounts.get(transferCount) || 0;
                    if (used < MULTI_TRANSFER_MAX_ROUTES_PER_TRANSFER) {
                        seenPaths.add(pathKey);
                        transferCounts.set(transferCount, used + 1);
                        routes.push(multiOutputRoute(legs));
                    }
                    break;
                }
            }

            if (state.legs.length + 1 >= MULTI_TRANSFER_MAX_LEGS) continue;
            const currentCity =
                (resolveStation(state.currentName)?.city || '').trim() || '';
            const stateHubReps =
                state.legs.length === 0
                    ? originHubReps
                    : hubReps.filter((item) => item.city !== currentCity).slice(0, 4);
            for (const hub of stateHubReps) {
                const hubCandidates: MultiEdge[] = [];
                for (const offset of offsets) {
                    const rows = await fetchMultiCityRows(
                        addDays(date, offset),
                        fromCode,
                        hub.rep.station_code,
                        ctx
                    );
                    if (rows === null) continue;
                    const feasible = rows
                        .filter(
                            (row) =>
                                cleanStationName(row.from_station) === state.currentName &&
                                !visitedSet.has(cleanStationName(row.to_station)) &&
                                cleanStationName(row.to_station) !== destName &&
                                cleanStationName(row.to_station) !== originName &&
                                cleanStationName(row.to_station) !== state.currentName
                        )
                        .map((row) => multiBuildEdge(row, offset, date))
                        .filter((row): row is MultiEdge => Boolean(row))
                        .filter((edge) =>
                            multiEdgeFeasible(state, edge, minTransferMinutes, maxTransferMinutes)
                        )
                        .filter(
                            (edge) =>
                                state.legs.length > 0 ||
                                clockWithinRange(edge.start_time, startFrom, startTo)
                        );
                    if (!feasible.length) continue;
                    const bestByStation = new Map<string, MultiEdge>();
                    for (const edge of feasible) {
                        const toName = cleanStationName(edge.to_station);
                        const current = bestByStation.get(toName);
                        if (!current || edge.depAbs < current.depAbs) {
                            bestByStation.set(toName, edge);
                        }
                    }
                    hubCandidates.push(...bestByStation.values());
                }
                hubCandidates.sort((a, b) => a.arrAbs - b.arrAbs || a.depAbs - b.depAbs);
                for (const edge of hubCandidates.slice(0, 2)) {
                    const prev = state.legs[state.legs.length - 1];
                    const sameTrain = state.legs.length
                        ? multiIsSameTrainConnection(prev, edge)
                        : false;
                    const wait = state.legs.length ? edge.depAbs - prev.arrAbs : 0;
                    const legs = [
                        ...state.legs,
                        { ...edge, waitFromPrev: wait, sameTrainFromPrev: sameTrain },
                    ];
                    const pathKey = [
                        originName,
                        ...legs.map((leg) => cleanStationName(leg.to_station)),
                    ].join('>');
                    if (seenPaths.has(pathKey)) continue;
                    seenPaths.add(pathKey);
                    nextFrontier.push({
                        legs,
                        currentName: cleanStationName(edge.to_station),
                        currentCode: edge.to_station_code,
                        arrivalAbs: edge.arrAbs,
                        visited: [...state.visited, cleanStationName(edge.to_station)],
                    });
                    if (nextFrontier.length >= MULTI_TRANSFER_MAX_STATES_PER_LEVEL) break;
                }
                if (nextFrontier.length >= MULTI_TRANSFER_MAX_STATES_PER_LEVEL) break;
            }
        }
        frontier = nextFrontier;
    }

    if (!routes.length && ctx.successfulQueries === 0 && ctx.lastError) {
        throw ctx.lastError;
    }

    routes.sort(
        (a, b) =>
            a.transfer_count - b.transfer_count ||
            `${a.start_date} ${a.start_time}`.localeCompare(
                `${b.start_date} ${b.start_time}`
            ) ||
            a.total_minutes - b.total_minutes
    );
    return {
        date,
        from: toSummary(fromStation),
        to: toSummary(toStation),
        min_transfer_minutes: minTransferMinutes,
        max_transfer_minutes: maxTransferMinutes,
        max_transfers: MULTI_TRANSFER_MAX_LEGS - 1,
        routes,
        query_count: ctx.queryCount,
    };
}

export type CalendarDayStatus =
    | 'available'
    | 'waitlist'
    | 'presale'
    | 'none'
    | 'no_class'
    | 'error';

export type CalendarDay = {
    date: string;
    price: number | null;
    priceTrain: string | null;
    status: CalendarDayStatus;
    statusText: string;
    trainCount: number;
    availableCount: number;
    error?: string;
};

const calendarCache = new Map<string, { at: number; day: CalendarDay }>();

function summarizeCalendarDay(date: string, tickets: TicketInfo[]): CalendarDay {
    const secondClass = tickets
        .map((t) => ({
            ticket: t,
            price: t.prices.find((p) => p.seat_name === '二等座'),
        }))
        .filter((x) => x.price !== undefined);
    if (secondClass.length === 0) {
        return {
            date,
            price: null,
            priceTrain: null,
            status: 'no_class',
            statusText: tickets.length ? '无二等座' : '无车次',
            trainCount: tickets.length,
            availableCount: 0,
        };
    }
    const available = secondClass.filter(
        (x) => ticketStatusKind(x.price!.num) === 'available'
    );
    const waitlist = secondClass.filter(
        (x) => ticketStatusKind(x.price!.num) === 'waitlist'
    );
    const presale = secondClass.filter(
        (x) => x.ticket.sale_state === 'not_sale' || x.price!.num === '未起售'
    );
    let pool = available;
    let status: CalendarDayStatus = 'available';
    if (available.length === 0) {
        if (waitlist.length > 0) {
            pool = waitlist;
            status = 'waitlist';
        } else if (presale.length === secondClass.length) {
            pool = secondClass;
            status = 'presale';
        } else {
            pool = secondClass;
            status = 'none';
        }
    }
    const best = pool.reduce((prev, cur) =>
        (cur.price!.price || Number.MAX_SAFE_INTEGER) <
        (prev.price!.price || Number.MAX_SAFE_INTEGER)
            ? cur
            : prev
    );
    const statusText =
        status === 'available'
            ? '有票'
            : status === 'waitlist'
              ? '候补'
              : status === 'presale'
                ? '未起售'
                : '无票';
    return {
        date,
        price: best.price!.price || null,
        priceTrain: best.ticket.start_train_code,
        status,
        statusText,
        trainCount: tickets.length,
        availableCount: available.length,
    };
}

export type PriceCalendarInput = {
    from: string;
    to: string;
    startDate: string;
    endDate: string;
};

export async function queryPriceCalendar(q: PriceCalendarInput) {
    const fromStation = resolveStation(q.from);
    if (!fromStation) throw new Error(`未找到出发站：${q.from}`);
    const toStation = resolveStation(q.to);
    if (!toStation) throw new Error(`未找到到达站：${q.to}`);
    const startDate = String(q.startDate || '').trim();
    const endDate = String(q.endDate || '').trim();
    if (!isValidDateStr(startDate) || !isValidDateStr(endDate)) {
        throw new Error('日期格式应为 yyyy-MM-dd');
    }
    if (startDate > endDate) throw new Error('开始日期不能晚于结束日期');
    const today = getTodayShanghai();
    if (startDate < today) throw new Error('开始日期不能早于今天');
    const dates: string[] = [];
    let cursor = startDate;
    while (cursor <= endDate && dates.length <= 15) {
        dates.push(cursor);
        cursor = addDays(cursor, 1);
    }
    if (dates.length === 0) throw new Error('日期范围无效');
    if (cursor <= endDate) throw new Error('一次最多对比 15 天');
    const days: CalendarDay[] = [];
    for (let i = 0; i < dates.length; i++) {
        const date = dates[i];
        const key = `${fromStation.station_code}|${toStation.station_code}|${date}`;
        const cached = calendarCache.get(key);
        if (cached && Date.now() - cached.at < 120000) {
            days.push(cached.day);
            continue;
        }
        try {
            const tickets = await queryTicketsRaw(
                date,
                fromStation.station_code,
                toStation.station_code,
                cleanStationName(fromStation.station_name),
                cleanStationName(toStation.station_name)
            );
            const day = summarizeCalendarDay(date, tickets);
            calendarCache.set(key, { at: Date.now(), day });
            days.push(day);
        } catch (error) {
            days.push({
                date,
                price: null,
                priceTrain: null,
                status: 'error',
                statusText: '查询失败',
                trainCount: 0,
                availableCount: 0,
                error: error instanceof Error ? error.message : String(error),
            });
        }
        if (i < dates.length - 1) await sleep(180);
    }
    return {
        from: toSummary(fromStation),
        to: toSummary(toStation),
        startDate,
        endDate,
        days,
    };
}

const interlineCalendarCache = new Map<string, { at: number; day: CalendarDay }>();

function roundPrice(value: number): number {
    return Math.round(value * 10) / 10;
}

function minPriceOf(prices: Price[]): number | null {
    const values = prices
        .map((p) => Number(p.price))
        .filter((n) => Number.isFinite(n) && n > 0);
    if (!values.length) return null;
    return Math.min(...values);
}

type InterlinePlanSummary = {
    plan: InterlineInfo;
    allAvailable: boolean;
    availableTotal: number | null;
    waitlistCapable: boolean;
    waitlistTotal: number | null;
    referencePrice: number | null;
};

// 每条中转方案：任一程都必须是同一程内可买到的席别；最低总价 = 各程最低可购价之和
function summarizeInterlinePlan(plan: InterlineInfo): InterlinePlanSummary {
    const legs = (plan.ticketList || []).filter(Boolean);
    if (!legs.length) {
        return {
            plan,
            allAvailable: false,
            availableTotal: null,
            waitlistCapable: false,
            waitlistTotal: null,
            referencePrice: null,
        };
    }
    let allAvailable = true;
    let availableTotal = 0;
    let waitlistCapable = true;
    let waitlistTotal = 0;
    let hasWaitlist = false;
    let referenceOk = true;
    let referenceTotal = 0;
    for (const leg of legs) {
        const prices = (leg.prices || []).filter((p) => Number(p.price) > 0);
        const available = prices.filter((p) => ticketStatusKind(p.num) === 'available');
        const waitlist = prices.filter((p) => ticketStatusKind(p.num) === 'waitlist');
        const availableMin = minPriceOf(available);
        const waitlistMin = minPriceOf(waitlist);
        if (availableMin !== null) {
            availableTotal += availableMin;
        } else {
            allAvailable = false;
        }
        if (availableMin !== null) {
            waitlistTotal += availableMin;
        } else if (waitlistMin !== null) {
            waitlistTotal += waitlistMin;
            hasWaitlist = true;
        } else {
            waitlistCapable = false;
        }
        const anyMin = minPriceOf(prices);
        if (anyMin !== null) {
            referenceTotal += anyMin;
        } else {
            referenceOk = false;
        }
    }
    return {
        plan,
        allAvailable,
        availableTotal: allAvailable ? roundPrice(availableTotal) : null,
        waitlistCapable: waitlistCapable && hasWaitlist,
        waitlistTotal: waitlistCapable && hasWaitlist ? roundPrice(waitlistTotal) : null,
        referencePrice: referenceOk ? roundPrice(referenceTotal) : null,
    };
}

function interlinePlanTrainLabel(plan: InterlineInfo): string {
    return (plan.ticketList || [])
        .map((leg) => leg.start_train_code)
        .filter(Boolean)
        .join('→');
}

function summarizeInterlineCalendarDay(date: string, plans: InterlineInfo[]): CalendarDay {
    if (!plans.length) {
        return {
            date,
            price: null,
            priceTrain: null,
            status: 'none',
            statusText: '无方案',
            trainCount: 0,
            availableCount: 0,
        };
    }
    const summaries = plans.map(summarizeInterlinePlan);
    const available = summaries.filter((s) => s.allAvailable && s.availableTotal !== null);
    if (available.length) {
        const best = available.reduce((a, b) =>
            b.availableTotal! < a.availableTotal! ? b : a
        );
        return {
            date,
            price: best.availableTotal,
            priceTrain: interlinePlanTrainLabel(best.plan),
            status: 'available',
            statusText: '有票',
            trainCount: plans.length,
            availableCount: available.length,
        };
    }
    const waitlist = summaries.filter((s) => s.waitlistCapable && s.waitlistTotal !== null);
    if (waitlist.length) {
        const best = waitlist.reduce((a, b) =>
            b.waitlistTotal! < a.waitlistTotal! ? b : a
        );
        return {
            date,
            price: best.waitlistTotal,
            priceTrain: interlinePlanTrainLabel(best.plan),
            status: 'waitlist',
            statusText: '候补',
            trainCount: plans.length,
            availableCount: 0,
        };
    }
    const references = summaries.filter((s) => s.referencePrice !== null);
    if (!references.length) {
        return {
            date,
            price: null,
            priceTrain: null,
            status: 'no_class',
            statusText: '无席别',
            trainCount: plans.length,
            availableCount: 0,
        };
    }
    const best = references.reduce((a, b) =>
        b.referencePrice! < a.referencePrice! ? b : a
    );
    const allLegsNotSale = plans.every((plan) => {
        const legs = (plan.ticketList || []).filter(Boolean);
        return legs.length > 0 && legs.every((leg) => leg.sale_state === 'not_sale');
    });
    if (allLegsNotSale) {
        return {
            date,
            price: best.referencePrice,
            priceTrain: interlinePlanTrainLabel(best.plan),
            status: 'presale',
            statusText: '未起售',
            trainCount: plans.length,
            availableCount: 0,
        };
    }
    return {
        date,
        price: best.referencePrice,
        priceTrain: interlinePlanTrainLabel(best.plan),
        status: 'none',
        statusText: '无票',
        trainCount: plans.length,
        availableCount: 0,
    };
}

export type InterlinePriceCalendarInput = {
    from: string;
    to: string;
    middleStation?: string;
    middleStations?: string[];
    strictFrom?: boolean;
    strictTo?: boolean;
    strictMiddle?: boolean;
    showWZ?: boolean;
    startDate: string;
    endDate: string;
    limitedNum?: number;
};

function interlineCalendarDayRank(day: CalendarDay): number {
    switch (day.status) {
        case 'available':
            return 0;
        case 'waitlist':
            return 1;
        case 'presale':
            return 2;
        case 'no_class':
            return 3;
        case 'none':
            return 4;
        case 'error':
            return 5;
        default:
            return 6;
    }
}

// 多选中转站时按天合并价格条：有票优先，其次候补/未起售等，同状态下取最低价
function mergeInterlineCalendarDays(date: string, list: CalendarDay[]): CalendarDay {
    if (list.length <= 1) return list[0];
    const valid = list.filter((day) => day.status !== 'error');
    if (!valid.length) return list[0];
    const best = valid.reduce((a, b) => {
        const rankDiff = interlineCalendarDayRank(a) - interlineCalendarDayRank(b);
        if (rankDiff !== 0) return rankDiff < 0 ? a : b;
        const priceA = a.price ?? Number.POSITIVE_INFINITY;
        const priceB = b.price ?? Number.POSITIVE_INFINITY;
        if (priceA !== priceB) return priceB < priceA ? b : a;
        return a;
    });
    return {
        ...best,
        date,
        trainCount: valid.reduce((total, day) => total + (day.trainCount || 0), 0),
        availableCount: valid.reduce((total, day) => total + (day.availableCount || 0), 0),
    };
}

export async function queryInterlinePriceCalendar(q: InterlinePriceCalendarInput) {
    const fromStation = resolveStation(q.from);
    if (!fromStation) throw new Error(`未找到出发站：${q.from}`);
    const toStation = resolveStation(q.to);
    if (!toStation) throw new Error(`未找到到达站：${q.to}`);
    const middleStations = resolveInterlineMiddleStations(q.middleStations, q.middleStation);
    const startDate = String(q.startDate || '').trim();
    const endDate = String(q.endDate || '').trim();
    if (!isValidDateStr(startDate) || !isValidDateStr(endDate)) {
        throw new Error('日期格式应为 yyyy-MM-dd');
    }
    if (startDate > endDate) throw new Error('开始日期不能晚于结束日期');
    const today = getTodayShanghai();
    if (startDate < today) throw new Error('开始日期不能早于今天');
    const dates: string[] = [];
    let cursor = startDate;
    while (cursor <= endDate && dates.length <= 15) {
        dates.push(cursor);
        cursor = addDays(cursor, 1);
    }
    if (dates.length === 0) throw new Error('日期范围无效');
    if (cursor <= endDate) throw new Error('一次最多对比 15 天');
    const limitedNum = Math.min(10, Math.max(1, Number(q.limitedNum) || 10));
    const showWZ = Boolean(q.showWZ);
    // 指定中转站时默认按所选中转站统计（过滤同城其他车站），与列表中「严格筛选-中转」一致
    const strictMiddle = middleStations.length > 0 && q.strictMiddle !== false;
    // 出发/到达严格筛选与列表保持一致，否则会出现“列表 0 条但价格条显示有票”
    const strictFrom = q.strictFrom === true;
    const strictTo = q.strictTo === true;
    const targets: (StationData | null)[] = middleStations.length ? middleStations : [null];
    const days: CalendarDay[] = [];
    for (let i = 0; i < dates.length; i++) {
        const date = dates[i];
        const dayCandidates: CalendarDay[] = [];
        for (let j = 0; j < targets.length; j++) {
            const middleStation = targets[j];
            const key = `${fromStation.station_code}|${toStation.station_code}|${
                middleStation?.station_code || ''
            }|${strictMiddle ? '1' : '0'}|${strictFrom ? '1' : '0'}|${strictTo ? '1' : '0'}|${
                showWZ ? '1' : '0'
            }|${date}`;
            const cached = interlineCalendarCache.get(key);
            if (cached && Date.now() - cached.at < 120000) {
                dayCandidates.push(cached.day);
                continue;
            }
            try {
                let result = await queryInterline({
                    date,
                    from: fromStation.station_code,
                    to: toStation.station_code,
                    middleStation: middleStation?.station_code || '',
                    strictMiddleStation: strictMiddle,
                    strictFrom,
                    strictTo,
                    showWZ,
                    includeNoTicket: false,
                    limitedNum,
                });
                // 官方接口没有全有票方案时，再补齐候补/无票联程，日期条显示“候补”而不是“查询失败”
                if (!result.plans.length) {
                    result = await queryInterline({
                        date,
                        from: fromStation.station_code,
                        to: toStation.station_code,
                        middleStation: middleStation?.station_code || '',
                        strictMiddleStation: strictMiddle,
                        strictFrom,
                        strictTo,
                        showWZ,
                        includeNoTicket: true,
                        limitedNum,
                    });
                }
                const day = summarizeInterlineCalendarDay(date, result.plans);
                interlineCalendarCache.set(key, { at: Date.now(), day });
                dayCandidates.push(day);
            } catch (error) {
                dayCandidates.push({
                    date,
                    price: null,
                    priceTrain: null,
                    status: 'error',
                    statusText: '查询失败',
                    trainCount: 0,
                    availableCount: 0,
                    error: error instanceof Error ? error.message : String(error),
                });
            }
            if (j < targets.length - 1) await sleep(180);
        }
        days.push(mergeInterlineCalendarDays(date, dayCandidates));
        if (i < dates.length - 1) await sleep(180);
    }
    return {
        from: toSummary(fromStation),
        to: toSummary(toStation),
        middle: middleStations.length === 1 ? toSummary(middleStations[0]) : null,
        middles: middleStations.map(toSummary),
        startDate,
        endDate,
        days,
    };
}

export type InterlineDiscoveryStation = {
    code: string;
    name: string;
    city: string;
};

export type InterlineDiscoveryJob = {
    jobId: string;
    status: 'running' | 'done' | 'error';
    stage: string;
    doneCities: number;
    totalCities: number;
    requests: number;
    stations: InterlineDiscoveryStation[];
    partial: boolean;
    cached: boolean;
    message: string;
    createdAt: number;
    finishedAt: number;
};

type DiscoveryJobInternal = InterlineDiscoveryJob & {
    key: string;
    cancelled?: boolean;
};

const DISCOVERY_CANCELLED = '__DISCOVERY_CANCELLED__';

type DiscoveryLegPair = {
    first: TicketInfo;
    second: TicketInfo;
    stationCode: string;
    stationName: string;
    wait: number;
};

const discoveryJobs = new Map<string, DiscoveryJobInternal>();
const discoveryResultCache = new Map<
    string,
    { at: number; stations: InterlineDiscoveryStation[] }
>();
let lastDiscoveryRequestAt = 0;
let discoveryQueue: Promise<void> = Promise.resolve();

function snapshotDiscoveryJob(job: DiscoveryJobInternal): InterlineDiscoveryJob {
    return {
        jobId: job.jobId,
        status: job.status,
        stage: job.stage,
        doneCities: job.doneCities,
        totalCities: job.totalCities,
        requests: job.requests,
        stations: job.stations.map((station) => ({ ...station })),
        partial: job.partial,
        cached: job.cached,
        message: job.message,
        createdAt: job.createdAt,
        finishedAt: job.finishedAt,
    };
}

function pruneDiscoveryJobs(): void {
    const now = Date.now();
    for (const [id, job] of discoveryJobs) {
        if (
            job.status !== 'running' &&
            now - (job.finishedAt || job.createdAt) > 30 * 60 * 1000
        ) {
            discoveryJobs.delete(id);
        }
    }
    while (discoveryJobs.size > 60) {
        const oldestKey = discoveryJobs.keys().next().value;
        if (oldestKey) discoveryJobs.delete(oldestKey);
        else break;
    }
}

// 每次真正请求 12306 之前都等待足够间隔，避免短时间内高频访问触发风控
async function discoveryPacedRequest<T>(
    job: DiscoveryJobInternal,
    request: () => Promise<T>
): Promise<T> {
    if (job.cancelled) throw new Error(DISCOVERY_CANCELLED);
    if (lastDiscoveryRequestAt > 0) {
        const wait = DISCOVERY_REQUEST_GAP_MS - (Date.now() - lastDiscoveryRequestAt);
        if (wait > 0) await sleep(wait);
    }
    if (job.cancelled) throw new Error(DISCOVERY_CANCELLED);
    lastDiscoveryRequestAt = Date.now();
    job.requests++;
    return await request();
}

async function discoveryRequestWithRetry<T>(
    job: DiscoveryJobInternal,
    stage: string,
    request: () => Promise<T>
): Promise<T> {
    job.stage = stage;
    try {
        return await discoveryPacedRequest(job, request);
    } catch (firstError) {
        if (job.cancelled) throw new Error(DISCOVERY_CANCELLED);
        const message = firstError instanceof Error ? firstError.message : String(firstError);
        job.stage = `${stage.replace(/…$/, '')}失败，等待 ${Math.round(
            DISCOVERY_RETRY_DELAY_MS / 1000
        )} 秒后重试…`;
        await sleep(DISCOVERY_RETRY_DELAY_MS);
        if (job.cancelled) throw new Error(DISCOVERY_CANCELLED);
        try {
            return await discoveryPacedRequest(job, request);
        } catch {
            throw firstError instanceof Error
                ? firstError
                : new Error(message || '12306 请求失败');
        }
    }
}

function pickDiscoveryCityStation(city: string, fallbackCode?: string): StationData | null {
    const cityName = String(city || '').trim();
    if (!cityName) return fallbackCode ? resolveStation(fallbackCode) : null;
    const byCityName = resolveStation(cityName);
    if (byCityName && cleanStationName(byCityName.station_name) === cityName) {
        return byCityName;
    }
    const list = getStationsByCity(cityName);
    if (list.length) {
        const sorted = list.slice().sort((a, b) => {
            const ai = parseInt(a.station_index || '999', 10);
            const bi = parseInt(b.station_index || '999', 10);
            return (
                (Number.isFinite(ai) ? ai : 999) - (Number.isFinite(bi) ? bi : 999) ||
                String(a.station_code).localeCompare(String(b.station_code))
            );
        });
        if (sorted[0]) return sorted[0];
    }
    return fallbackCode ? resolveStation(fallbackCode) : null;
}

function pairDiscoveryLegs(firstLegs: TicketInfo[], secondLegs: TicketInfo[]): DiscoveryLegPair[] {
    type IndexedLeg = { leg: TicketInfo; startEpoch: number; arriveEpoch: number };
    const byCode = new Map<string, IndexedLeg[]>();
    const byName = new Map<string, IndexedLeg[]>();
    const add = (map: Map<string, IndexedLeg[]>, key: string, entry: IndexedLeg) => {
        if (!key) return;
        if (!map.has(key)) map.set(key, []);
        map.get(key)!.push(entry);
    };
    for (const leg of secondLegs) {
        const startEpoch = timeToEpochMinutes(leg.start_date, leg.start_time);
        const arriveEpoch = timeToEpochMinutes(leg.arrive_date, leg.arrive_time);
        if (startEpoch === null || arriveEpoch === null || arriveEpoch <= startEpoch) continue;
        const entry = { leg, startEpoch, arriveEpoch };
        add(byCode, String(leg.from_station_telecode || '').trim().toUpperCase(), entry);
        add(byName, cleanStationName(leg.from_station), entry);
    }
    for (const list of byCode.values()) list.sort((a, b) => a.startEpoch - b.startEpoch);
    for (const list of byName.values()) list.sort((a, b) => a.startEpoch - b.startEpoch);
    const pairs: DiscoveryLegPair[] = [];
    for (const first of firstLegs) {
        const firstStart = timeToEpochMinutes(first.start_date, first.start_time);
        const firstArrive = timeToEpochMinutes(first.arrive_date, first.arrive_time);
        if (firstStart === null || firstArrive === null) continue;
        const code = String(first.to_station_telecode || '').trim().toUpperCase();
        const name = cleanStationName(first.to_station);
        let candidates = code ? byCode.get(code) || [] : [];
        if (!candidates.length && name) candidates = byName.get(name) || [];
        for (const { leg: second, startEpoch: secondStart, arriveEpoch: secondArrive } of candidates) {
            const wait = secondStart - firstArrive;
            if (wait < 30 || wait > 6 * 60) continue;
            if (secondArrive - firstStart <= 0) continue;
            pairs.push({
                first,
                second,
                stationCode:
                    code || String(second.from_station_telecode || '').trim().toUpperCase(),
                stationName: name || cleanStationName(second.from_station),
                wait,
            });
        }
    }
    return pairs;
}

export function getInterlineDiscoveryJob(jobId: string): InterlineDiscoveryJob {
    const job = discoveryJobs.get(String(jobId || '').trim());
    if (!job) throw new Error('搜索任务不存在或已过期，请重新搜索');
    return snapshotDiscoveryJob(job);
}

export async function startInterlineDiscovery(q: {
    date: string;
    from: string;
    to: string;
    force?: boolean;
    strictFrom?: boolean;
    strictTo?: boolean;
}): Promise<InterlineDiscoveryJob> {
    const date = String(q.date || '').trim();
    if (!isValidDateStr(date)) throw new Error('日期格式应为 yyyy-MM-dd');
    if (date < getTodayShanghai()) throw new Error('查询日期不能早于今天');
    const fromStation = resolveStation(q.from);
    if (!fromStation) throw new Error(`未找到出发站：${q.from}`);
    const toStation = resolveStation(q.to);
    if (!toStation) throw new Error(`未找到到达站：${q.to}`);
    if (fromStation.station_code === toStation.station_code) {
        throw new Error('出发站和到达站不能相同');
    }
    const strictFrom = q.strictFrom === true;
    const strictTo = q.strictTo === true;
    pruneDiscoveryJobs();
    const key = `${date}|${fromStation.station_code}|${toStation.station_code}|${
        strictFrom ? '1' : '0'
    }|${strictTo ? '1' : '0'}`;
    const now = Date.now();
    const cached = discoveryResultCache.get(key);
    const jobId = `d${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    if (!q.force && cached && now - cached.at < DISCOVERY_RESULT_CACHE_TTL) {
        const cachedJob: DiscoveryJobInternal = {
            jobId,
            key,
            status: 'done',
            stage: '搜索完成（使用最近 10 分钟内的缓存结果）',
            doneCities: 0,
            totalCities: 0,
            requests: 0,
            stations: cached.stations.map((station) => ({ ...station })),
            partial: false,
            cached: true,
            message: `共发现 ${cached.stations.length} 个可选中转站（缓存结果）`,
            createdAt: now,
            finishedAt: now,
        };
        discoveryJobs.set(jobId, cachedJob);
        return snapshotDiscoveryJob(cachedJob);
    }
    // 同一时间只保留一个新的搜索任务，避免旧任务在后台继续发请求
    for (const existing of discoveryJobs.values()) {
        if (existing.status === 'running') {
            existing.cancelled = true;
            existing.status = 'error';
            existing.stage = '已取消';
            existing.message = '已被新的搜索任务取消';
            existing.finishedAt = Date.now();
        }
    }
    const job: DiscoveryJobInternal = {
        jobId,
        key,
        status: 'running',
        stage: '排队准备搜索…',
        doneCities: 0,
        totalCities: 0,
        requests: 0,
        stations: [],
        partial: false,
        cached: false,
        message: '',
        createdAt: now,
        finishedAt: 0,
    };
    discoveryJobs.set(jobId, job);
    discoveryQueue = discoveryQueue
        .then(() => runInterlineDiscoveryJob(job, date, fromStation, toStation, strictFrom, strictTo))
        .catch((error) => {
            if (job.status === 'running') {
                job.status = 'error';
                job.message = error instanceof Error ? error.message : String(error);
                job.stage = '搜索失败';
                job.finishedAt = Date.now();
            }
        });
    return snapshotDiscoveryJob(job);
}

async function runInterlineDiscoveryJob(
    job: DiscoveryJobInternal,
    date: string,
    fromStation: StationData,
    toStation: StationData,
    strictFrom = false,
    strictTo = false
): Promise<void> {
    if (job.cancelled) return;
    const officialEntries: string[] = [];
    const stationPairs = new Map<
        string,
        { code: string; name: string; city: string; pairs: number }
    >();
    const addStation = (code: string, name: string, city: string, pairs: number) => {
        const normalizedCode = String(code || '').trim().toUpperCase();
        const normalizedName = cleanStationName(name);
        if (!normalizedName) return;
        if (
            normalizedCode &&
            (normalizedCode === fromStation.station_code ||
                normalizedCode === toStation.station_code)
        ) {
            return;
        }
        if (
            !normalizedCode &&
            (normalizedName === cleanStationName(fromStation.station_name) ||
                normalizedName === cleanStationName(toStation.station_name))
        ) {
            return;
        }
        const key = normalizedCode || `name:${normalizedName}`;
        const existing = stationPairs.get(key);
        if (existing) {
            existing.pairs += pairs;
            if (!existing.city && city) existing.city = city;
            return;
        }
        stationPairs.set(key, { code: normalizedCode, name: normalizedName, city, pairs });
    };

    // 1) 官方推荐：只取第 1 页（不翻页），拿候选枢纽和单站中转方案
    try {
        if (!(lcPathCache && Date.now() < lcPathCache.expiresAt)) {
            await discoveryPacedRequest(job, () => getLCQueryPath());
        }
        const lcPath = await getLCQueryPath();
        if (!(cookieCache && Date.now() < cookieCache.expiresAt)) {
            await discoveryPacedRequest(job, () => getCookies());
        }
        const cookies = await getCookies();
        const params = new URLSearchParams({
            train_date: date,
            from_station_telecode: fromStation.station_code,
            to_station_telecode: toStation.station_code,
            middle_station: '',
            result_index: '0',
            can_query: 'Y',
            isShowWZ: 'Y',
            purpose_codes: '00',
            channel: 'E',
        });
        const response = await discoveryRequestWithRetry(
            job,
            '查询 12306 官方推荐中转站…',
            () =>
                fetchJson<InterlineQueryResponse>(`${API_BASE}${lcPath}`, params, {
                    Cookie: formatCookies(cookies),
                })
        );
        if (response?.data && typeof response.data === 'object') {
            const entries = Array.isArray(response.data.middleStationList)
                ? response.data.middleStationList
                : [];
            for (const entry of entries) {
                if (entry) officialEntries.push(String(entry));
            }
            const firstPage = Array.isArray(response.data.middleList)
                ? response.data.middleList
                : [];
            for (const plan of parseInterlinesInfo(firstPage, date)) {
                // 严格筛选开启时，官方推荐里不满足出发/到达站的方案不作为可选中转站
                if (strictFrom && !planMatchesFromStation(plan, fromStation)) continue;
                if (strictTo && !planMatchesToStation(plan, toStation)) continue;
                const name = cleanStationName(plan.middle_station_name);
                if (!name || /[-→]/.test(name)) continue;
                const rawCode = String(plan.middle_station_code || '').trim().toUpperCase();
                const station =
                    (rawCode && /^[A-Z]{3}$/.test(rawCode) ? resolveStation(rawCode) : null) ||
                    resolveStation(name);
                if (!station) continue;
                addStation(station.station_code, station.station_name, station.city || '', 1);
            }
        }
    } catch {
        if (job.cancelled) return;
        job.partial = true;
        job.message = '官方中转推荐查询失败，已按车站大屏继续查找；结果可能不完整';
    }

    // 2) 车站大屏：出发站看终到城市，到达站看始发城市
    let fromBoard: any[] = [];
    let toBoard: any[] = [];
    try {
        fromBoard = await discoveryRequestWithRetry(job, '读取出发站车次大屏…', () =>
            fetchMultiStationBoardRows(date, fromStation.station_code)
        );
    } catch {
        if (job.cancelled) return;
        job.partial = true;
        if (!job.message) job.message = '出发站大屏读取失败，结果可能不完整';
    }
    try {
        toBoard = await discoveryRequestWithRetry(job, '读取到达站车次大屏…', () =>
            fetchMultiStationBoardRows(date, toStation.station_code)
        );
    } catch {
        if (job.cancelled) return;
        job.partial = true;
        if (!job.message) job.message = '到达站大屏读取失败，结果可能不完整';
    }

    // 3) 候选城市打分：官方候选 + 到达站始发车次×5 + 出发站终到车次×1
    const cityMap = new Map<
        string,
        { city: string; rep: StationData; score: number; sourceCodes: string[] }
    >();
    const addCandidateCity = (station: StationData | null | undefined, weight: number) => {
        if (!station) return;
        const city = (station.city || '').trim() || cleanStationName(station.station_name);
        if (!city) return;
        const code = String(station.station_code || '').trim().toUpperCase();
        const existing = cityMap.get(city);
        if (existing) {
            existing.score += weight;
            if (code && !existing.sourceCodes.includes(code)) existing.sourceCodes.push(code);
            return;
        }
        const rep = pickDiscoveryCityStation(city, station.station_code);
        if (!rep) return;
        cityMap.set(city, { city, rep, score: weight, sourceCodes: code ? [code] : [] });
    };
    for (const entry of officialEntries) {
        const code = String(entry).split('#')[0].trim().toUpperCase();
        addCandidateCity(resolveStation(code), 1000);
    }
    for (const row of fromBoard) {
        addCandidateCity(
            resolveStation(String(row?.end_station_telecode || '').toUpperCase()),
            1
        );
    }
    for (const row of toBoard) {
        addCandidateCity(
            resolveStation(String(row?.start_station_telecode || '').toUpperCase()),
            5
        );
    }
    const candidates = [...cityMap.values()]
        .map((item) => {
            const cachedCode = item.sourceCodes.find(
                (code) =>
                    Boolean(getFreshInterlineLeg(date, fromStation.station_code, code)) &&
                    Boolean(getFreshInterlineLeg(date, code, toStation.station_code))
            );
            return { ...item, cachedCode };
        })
        .sort(
            (a, b) =>
                Number(Boolean(b.cachedCode)) - Number(Boolean(a.cachedCode)) ||
                b.score - a.score ||
                a.city.localeCompare(b.city, 'zh-CN')
        )
        .slice(0, DISCOVERY_MAX_CITIES);
    job.totalCities = candidates.length;
    job.stage = candidates.length
        ? `准备逐个验证 ${candidates.length} 个候选城市…`
        : '没有找到可验证的候选城市';

    // 4) 逐城验证：每两次 12306 请求间隔约 1.2 秒
    for (let index = 0; index < candidates.length; index++) {
        if (job.cancelled) return;
        const candidate = candidates[index];
        const queryCode = candidate.cachedCode || candidate.rep.station_code;
        job.stage = `正在验证候选城市：${candidate.city}（${index + 1}/${candidates.length}）…`;
        let firstLegs = candidate.cachedCode
            ? getFreshInterlineLeg(date, fromStation.station_code, queryCode)
            : null;
        let secondLegs = candidate.cachedCode
            ? getFreshInterlineLeg(date, queryCode, toStation.station_code)
            : null;
        if (!firstLegs || !secondLegs) {
            try {
                firstLegs = await discoveryRequestWithRetry(
                    job,
                    `查询 ${fromStation.station_name} → ${candidate.city}（${
                        index + 1
                    }/${candidates.length}）…`,
                    () => queryTicketsRaw(date, fromStation.station_code, queryCode)
                );
                storeInterlineLegCache(
                    date,
                    fromStation.station_code,
                    queryCode,
                    firstLegs
                );
                secondLegs = await discoveryRequestWithRetry(
                    job,
                    `查询 ${candidate.city} → ${toStation.station_name}（${
                        index + 1
                    }/${candidates.length}）…`,
                    () => queryTicketsRaw(date, queryCode, toStation.station_code)
                );
                storeInterlineLegCache(
                    date,
                    queryCode,
                    toStation.station_code,
                    secondLegs
                );
            } catch (error) {
                if (job.cancelled) return;
                job.partial = true;
                job.message = `${
                    error instanceof Error ? error.message : String(error)
                }，已保留已发现的中转站，请稍后再试`;
                job.stage = '遇到 12306 限流/失败，提前结束搜索';
                break;
            }
        }
        if (firstLegs.length && secondLegs.length) {
            const firstByStation = new Map<string, TicketInfo[]>();
            const secondByStation = new Map<string, TicketInfo[]>();
            const seenLeg = new Set<string>();
            for (const pair of pairDiscoveryLegs(firstLegs, secondLegs)) {
                // 严格筛选开启时，只认第一程确实从所选出发站出发、最后一程确实到达所选到达站的组合
                if (
                    strictFrom &&
                    !stationRefMatches(
                        pair.first.from_station,
                        pair.first.from_station_telecode,
                        fromStation
                    )
                ) {
                    continue;
                }
                if (
                    strictTo &&
                    !stationRefMatches(
                        pair.second.to_station,
                        pair.second.to_station_telecode,
                        toStation
                    )
                ) {
                    continue;
                }
                const station =
                    (pair.stationCode ? resolveStation(pair.stationCode) : null) ||
                    resolveStation(pair.stationName);
                if (!station) continue;
                if (
                    station.station_code === fromStation.station_code ||
                    station.station_code === toStation.station_code
                ) {
                    continue;
                }
                addStation(
                    station.station_code,
                    station.station_name,
                    station.city || candidate.city,
                    1
                );
                const legId = (leg: TicketInfo) =>
                    `${leg.train_no}|${leg.start_train_code}|${leg.start_date}|${leg.start_time}|${leg.arrive_date}|${leg.arrive_time}`;
                const firstKey = `${station.station_code}|F|${legId(pair.first)}`;
                if (!seenLeg.has(firstKey)) {
                    seenLeg.add(firstKey);
                    if (!firstByStation.has(station.station_code)) {
                        firstByStation.set(station.station_code, []);
                    }
                    firstByStation.get(station.station_code)!.push(pair.first);
                }
                const secondKey = `${station.station_code}|S|${legId(pair.second)}`;
                if (!seenLeg.has(secondKey)) {
                    seenLeg.add(secondKey);
                    if (!secondByStation.has(station.station_code)) {
                        secondByStation.set(station.station_code, []);
                    }
                    secondByStation.get(station.station_code)!.push(pair.second);
                }
            }
            // 把发现的中转站直达腿单独缓存，选中后查询无需再次请求这两段直达
            for (const [stationCode, legs] of firstByStation) {
                if (!getFreshInterlineLeg(date, fromStation.station_code, stationCode)) {
                    storeInterlineLegCache(
                        date,
                        fromStation.station_code,
                        stationCode,
                        legs
                    );
                }
                const reverseLegs = secondByStation.get(stationCode);
                if (
                    reverseLegs &&
                    !getFreshInterlineLeg(date, stationCode, toStation.station_code)
                ) {
                    storeInterlineLegCache(
                        date,
                        stationCode,
                        toStation.station_code,
                        reverseLegs
                    );
                }
            }
        }
        job.doneCities = index + 1;
    }

    const stations = [...stationPairs.values()]
        .sort((a, b) => b.pairs - a.pairs || a.name.localeCompare(b.name, 'zh-CN'))
        .map((item) => ({ code: item.code, name: item.name, city: item.city }));
    job.stations = stations;
    job.status = 'done';
    job.finishedAt = Date.now();
    job.stage = job.partial ? '搜索结束（部分结果）' : '搜索完成';
    if (!job.message.trim()) {
        job.message = job.partial
            ? '部分查询失败，结果可能不完整，请稍后再试'
            : stations.length
              ? `共发现 ${stations.length} 个可选中转站`
              : '没有发现可衔接的中转站，换个日期或手动输入车站试试';
    }
    if (!job.partial) {
        if (discoveryResultCache.size >= 60) {
            const oldestKey = discoveryResultCache.keys().next().value;
            if (oldestKey) discoveryResultCache.delete(oldestKey);
        }
        discoveryResultCache.delete(job.key);
        discoveryResultCache.set(job.key, {
            at: Date.now(),
            stations: stations.map((station) => ({ ...station })),
        });
    }
}

export function build12306SearchUrl(
    fromName: string,
    fromCode: string,
    toName: string,
    toCode: string,
    date: string
): string {
    const fs = `${encodeURIComponent(fromName)},${encodeURIComponent(fromCode)}`;
    const ts = `${encodeURIComponent(toName)},${encodeURIComponent(toCode)}`;
    return `https://kyfw.12306.cn/otn/leftTicket/init?linktypeid=dc&fs=${fs}&ts=${ts}&date=${encodeURIComponent(date)}&flag=N,N,Y`;
}
