export type StationData = {
    station_id: string;
    station_name: string;
    station_code: string;
    station_pinyin: string;
    station_short: string;
    station_index: string;
    code: string;
    city: string;
    r1: string;
    r2: string;
};

export type StationSummary = {
    code: string;
    name: string;
    city: string;
    pinyin: string;
    short: string;
};

export type Price = {
    seat_name: string;
    short: string;
    seat_type_code: string;
    num: string;
    price: number;
    discount: number | null;
};

export type SaleState = 'onsale' | 'not_sale' | 'suspended';

export type TicketInfo = {
    train_no: string;
    start_train_code: string;
    start_date: string;
    start_time: string;
    arrive_date: string;
    arrive_time: string;
    lishi: string;
    from_station: string;
    to_station: string;
    from_station_telecode: string;
    to_station_telecode: string;
    prices: Price[];
    dw_flag: string[];
    sale_state?: SaleState;
    sale_text?: string;
    sale_at?: string;
};

export type InterlineInfo = {
    lishi: string;
    start_time: string;
    start_date: string;
    middle_date: string;
    arrive_date: string;
    arrive_time: string;
    from_station_code: string;
    from_station_name: string;
    middle_station_code: string;
    middle_station_name: string;
    end_station_code: string;
    end_station_name: string;
    start_train_code: string;
    first_train_no: string;
    second_train_no: string;
    train_count: number;
    ticketList: TicketInfo[];
    same_station: boolean;
    same_train: boolean;
    wait_time: string;
};

export type RouteStationInfo = {
    train_class_name?: string;
    service_type?: string;
    end_station_name?: string;
    station_name: string;
    station_train_code: string;
    arrive_time: string;
    start_time: string;
    lishi: string;
    arrive_day_str: string;
};

export type TimetableStationTrain = {
    train_code: string;
    train_no: string;
    train_class_name: string;
    origin_station: string;
    destination_station: string;
    arrive_time: string;
    start_time: string;
    origin_depart_time: string;
    origin_depart_day_offset: number | null;
    destination_arrive_time: string;
    destination_arrive_day_offset: number | null;
    is_origin: boolean;
    is_terminal: boolean;
    stopover_minutes: number | null;
    platform: string;
};

export type TimetablePairTrain = {
    train_code: string;
    train_no: string;
    from_station: string;
    from_station_code: string;
    to_station: string;
    to_station_code: string;
    origin_station: string;
    destination_station: string;
    start_date: string;
    start_time: string;
    arrive_date: string;
    arrive_time: string;
    lishi: string;
};

export type MultiTransferLeg = {
    train_code: string;
    train_no: string;
    from_station: string;
    from_station_code: string;
    to_station: string;
    to_station_code: string;
    origin_station: string;
    destination_station: string;
    start_date: string;
    start_time: string;
    arrive_date: string;
    arrive_time: string;
    lishi: string;
    min_price: number | null;
};

export type MultiTransferTransfer = {
    station: string;
    station_code: string;
    arrive_date: string;
    arrive_time: string;
    depart_date: string;
    depart_time: string;
    wait_minutes: number;
    same_train: boolean;
};

export type MultiTransferRoute = {
    legs: MultiTransferLeg[];
    transfers: MultiTransferTransfer[];
    transfer_count: number;
    start_date: string;
    start_time: string;
    arrive_date: string;
    arrive_time: string;
    total_minutes: number;
    total_lishi: string;
    total_wait_minutes: number;
    total_min_price: number | null;
};

export type StationRef = {
    code: string;
    name: string;
};

export type HistoryItem = {
    id: string;
    type: 'direct' | 'interline';
    from: StationRef;
    to: StationRef;
    middle?: StationRef | null;
    middles?: StationRef[];
    date: string;
    createdAt: number;
};

export type FavoriteRoute = {
    id: string;
    from: StationRef;
    to: StationRef;
    label?: string;
    createdAt: number;
};

export type FavoriteTrain = {
    id: string;
    trainCode: string;
    from?: StationRef | null;
    to?: StationRef | null;
    createdAt: number;
};

export type FavoriteStation = {
    id: string;
    code: string;
    name: string;
    createdAt: number;
};

export type TriggerFlags = {
    available: boolean;
    noneToAvailable: boolean;
    waitlist: boolean;
};

export type MonitorSeatState = {
    num: string;
    kind: 'available' | 'waitlist' | 'none';
};

export type MonitorTask = {
    id: string;
    createdAt: number;
    from: StationRef;
    to: StationRef;
    date: string;
    trainCodes: string[];
    seats: string[];
    triggers: TriggerFlags;
    enabled: boolean;
    expired: boolean;
    baselineDone: boolean;
    state: Record<string, Record<string, MonitorSeatState>>;
    lastCheckedAt: number | null;
    lastError: string | null;
    lastSummary: string | null;
    hitCount: number;
};

export type MonitorHit = {
    id: string;
    taskId: string;
    createdAt: number;
    from: StationRef;
    to: StationRef;
    date: string;
    trainCode: string;
    seatName: string;
    price: number;
    num: string;
    statusText: string;
    trigger: 'available' | 'noneToAvailable' | 'waitlist';
    triggerLabel: string;
    message: string;
};

export type Settings = {
    theme: 'light' | 'dark';
    refreshIntervalSec: number;
    autoRefreshEnabled: boolean;
    historyLimit: number;
    density: 'compact' | 'comfortable';
};

export type Favorites = {
    routes: FavoriteRoute[];
    trains: FavoriteTrain[];
    stations: FavoriteStation[];
};

export type AppData = {
    version: 1;
    settings: Settings;
    favorites: Favorites;
    history: HistoryItem[];
    monitors: MonitorTask[];
    monitorHits: MonitorHit[];
};
