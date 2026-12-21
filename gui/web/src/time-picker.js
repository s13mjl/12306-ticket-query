import { esc, normalizeDurationText } from './ui.js';

const ROW_HEIGHT = 24;
const WHEEL_THRESHOLD = 60;
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const DURATION_HOURS = Array.from({ length: 100 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

let activePicker = null;

function pad2(value) {
    return String(value).padStart(2, '0');
}

export function parseTimeText(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    const m = /^(\d{1,2}):?(\d{2})$/.exec(raw);
    if (!m) return null;
    const hours = Number(m[1]);
    const minutes = Number(m[2]);
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return { hour: pad2(hours), minute: pad2(minutes) };
}

export function normalizeTimeText(value) {
    const parsed = parseTimeText(value);
    return parsed ? `${parsed.hour}:${parsed.minute}` : '';
}

// 总历时：支持 hh:mm（小时可超过 23）、小数小时（2.5）、x小时y分 等写法，统一解析为 { hour, minute }
function parseDurationParts(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    const normalized = normalizeDurationText(raw);
    if (!normalized) return null;
    const [hour, minute] = normalized.split(':');
    return { hour, minute };
}

export function closeActiveTimePicker() {
    if (activePicker) {
        const picker = activePicker;
        activePicker = null;
        picker.close();
    }
}

function enhanceTimeInput(input, options = {}) {
    const isDuration = options.mode === 'duration';
    const parseParts = isDuration ? parseDurationParts : parseTimeText;
    const normalizeText = (value) => {
        const parsed = parseParts(value);
        return parsed ? `${parsed.hour}:${parsed.minute}` : '';
    };
    const hourValues = isDuration ? DURATION_HOURS : HOURS;

    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    if (!isDuration) {
        input.setAttribute('inputmode', 'numeric');
        input.maxLength = 5;
    }
    if (!input.getAttribute('placeholder')) input.placeholder = '--:--';
    let lastValid = normalizeText(input.value);
    let popup = null;
    let currentHour = null;
    let currentMinute = null;
    let hourCol = null;
    let minuteCol = null;

    const closePopup = () => {
        if (!popup) return;
        popup.remove();
        popup = null;
        hourCol = null;
        minuteCol = null;
        document.removeEventListener('mousedown', onDocMouseDown, true);
        document.removeEventListener('keydown', onDocKeyDown, true);
        window.removeEventListener('resize', closePopup);
        window.removeEventListener('scroll', closePopup);
        if (activePicker && activePicker.input === input) activePicker = null;
    };

    const onDocMouseDown = (event) => {
        if (!popup) return;
        if (popup.contains(event.target) || event.target === input) return;
        closePopup();
    };

    const onDocKeyDown = (event) => {
        if (event.key === 'Escape') {
            closePopup();
            input.focus();
        }
    };

    const highlightSelected = () => {
        if (!popup) return;
        popup.querySelectorAll('.time-item').forEach((item) => {
            const isHour = item.dataset.kind === 'hour';
            const selected = isHour ? item.dataset.value === currentHour : item.dataset.value === currentMinute;
            item.classList.toggle('selected', selected);
        });
    };

    const commitValue = (nextValue) => {
        const changed = input.value !== nextValue;
        input.value = nextValue;
        lastValid = nextValue;
        const parsed = parseParts(nextValue);
        currentHour = parsed ? parsed.hour : null;
        currentMinute = parsed ? parsed.minute : null;
        highlightSelected();
        if (changed) {
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }
    };

    const buildColumn = (kind, values) => {
        const wrap = document.createElement('div');
        wrap.className = 'time-col-wrap';
        const title = document.createElement('div');
        title.className = 'time-col-title';
        title.textContent = kind === 'hour' ? '时' : '分';
        wrap.appendChild(title);
        const col = document.createElement('div');
        col.className = 'time-col';
        col.innerHTML = values
            .map(
                (value) =>
                    `<button type="button" class="time-item" data-kind="${kind}" data-value="${value}">${esc(value)}</button>`
            )
            .join('');
        // 自定义滚轮：每次滚动只移动一行（24px），避免原生 time 选择器一次跳很多格
        let wheelAcc = 0;
        let wheelTimer = null;
        col.addEventListener(
            'wheel',
            (event) => {
                event.preventDefault();
                wheelAcc += event.deltaY;
                if (wheelTimer) clearTimeout(wheelTimer);
                wheelTimer = setTimeout(() => {
                    wheelAcc = 0;
                }, 180);
                if (Math.abs(wheelAcc) >= WHEEL_THRESHOLD) {
                    const direction = wheelAcc > 0 ? 1 : -1;
                    col.scrollTop += direction * ROW_HEIGHT;
                    wheelAcc = 0;
                }
            },
            { passive: false }
        );
        wrap.appendChild(col);
        return { wrap, col };
    };

    const scrollColumnToSelected = (col, value) => {
        if (!col) return;
        const index = value ? Array.from(col.querySelectorAll('.time-item')).findIndex((item) => item.dataset.value === value) : -1;
        if (index >= 0) {
            col.scrollTop = Math.max(0, index * ROW_HEIGHT - Math.floor((col.clientHeight - ROW_HEIGHT) / 2));
        } else {
            col.scrollTop = 0;
        }
    };

    const openPopup = () => {
        if (popup) return;
        closeActiveTimePicker();
        const parsed = parseParts(input.value);
        currentHour = parsed ? parsed.hour : null;
        currentMinute = parsed ? parsed.minute : null;

        popup = document.createElement('div');
        popup.className = 'time-pop';
        const hourBuilt = buildColumn('hour', hourValues);
        const minuteBuilt = buildColumn('minute', MINUTES);
        hourCol = hourBuilt.col;
        minuteCol = minuteBuilt.col;
        popup.appendChild(hourBuilt.wrap);
        popup.appendChild(minuteBuilt.wrap);
        popup.addEventListener('mousedown', (event) => {
            if (event.target.closest('.time-item')) event.preventDefault();
        });
        popup.addEventListener('click', (event) => {
            const item = event.target.closest('.time-item');
            if (!item) return;
            event.preventDefault();
            if (item.dataset.kind === 'hour') {
                const minute = currentMinute || '00';
                commitValue(`${item.dataset.value}:${minute}`);
            } else {
                const hour = currentHour || '00';
                commitValue(`${hour}:${item.dataset.value}`);
            }
        });
        document.body.appendChild(popup);

        const rect = input.getBoundingClientRect();
        const popupWidth = 138;
        const popupHeight = 232;
        let left = rect.left;
        let top = rect.bottom + 4;
        if (left + popupWidth > window.innerWidth - 8) left = window.innerWidth - popupWidth - 8;
        if (top + popupHeight > window.innerHeight - 8) top = Math.max(8, rect.top - popupHeight - 4);
        popup.style.left = `${Math.max(8, left)}px`;
        popup.style.top = `${Math.max(8, top)}px`;

        highlightSelected();
        scrollColumnToSelected(hourCol, currentHour);
        scrollColumnToSelected(minuteCol, currentMinute);
        document.addEventListener('mousedown', onDocMouseDown, true);
        document.addEventListener('keydown', onDocKeyDown, true);
        window.addEventListener('resize', closePopup);
        window.addEventListener('scroll', closePopup);
        activePicker = { input, close: closePopup };
    };

    const finalizeTypedValue = () => {
        const raw = input.value.trim();
        const before = input.value;
        let next = '';
        if (raw) {
            const normalized = normalizeText(raw);
            next = normalized || lastValid || '';
        }
        input.value = next;
        lastValid = next;
        const parsed = parseParts(next);
        currentHour = parsed ? parsed.hour : null;
        currentMinute = parsed ? parsed.minute : null;
        highlightSelected();
        if (input.value !== before) {
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }
    };

    input.addEventListener('focus', () => {
        lastValid = normalizeText(input.value);
        openPopup();
    });
    input.addEventListener('click', () => {
        if (!popup) {
            lastValid = normalizeText(input.value);
            openPopup();
        }
    });
    input.addEventListener('input', () => {
        const parsed = parseParts(input.value);
        if (popup && parsed) {
            currentHour = parsed.hour;
            currentMinute = parsed.minute;
            highlightSelected();
        }
    });
    input.addEventListener('blur', () => {
        finalizeTypedValue();
    });
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            finalizeTypedValue();
            closePopup();
        } else if (event.key === 'Escape') {
            closePopup();
        }
    });
}

export function enhanceTimeInputs(container) {
    container.querySelectorAll('input.time-input').forEach((input) => {
        if (input.dataset.timeEnhanced === '1') return;
        input.dataset.timeEnhanced = '1';
        enhanceTimeInput(input, { mode: 'clock' });
    });
    container.querySelectorAll('input.duration-input').forEach((input) => {
        if (input.dataset.timeEnhanced === '1') return;
        input.dataset.timeEnhanced = '1';
        enhanceTimeInput(input, { mode: 'duration' });
    });
}
