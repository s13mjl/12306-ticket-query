import { api } from './api.js';
import { esc } from './ui.js';

export class StationPicker {
    constructor(options = {}) {
        const {
            value = null,
            placeholder = '城市 / 车站 / 拼音 / 三字码',
            allowEmpty = false,
            onChange = () => {},
            ariaLabel = '车站',
        } = options;
        this.allowEmpty = allowEmpty;
        this.onChange = onChange;
        this.value = value && value.code ? { code: value.code, name: value.name } : null;
        this.items = [];
        this.activeIndex = -1;
        this.seq = 0;
        this.debounceTimer = null;

        this.el = document.createElement('div');
        this.el.className = 'station-picker';
        this.el.innerHTML = `
          <div class="sp-input">
            <input type="text" autocomplete="off" spellcheck="false" aria-label="${esc(ariaLabel)}" placeholder="${esc(placeholder)}">
            <span class="sp-code"></span>
          </div>
          <div class="sp-dropdown" hidden></div>`;
        this.input = this.el.querySelector('input');
        this.codeEl = this.el.querySelector('.sp-code');
        this.dropdown = this.el.querySelector('.sp-dropdown');
        if (this.value) {
            this.input.value = this.value.name;
            this.codeEl.textContent = this.value.code;
        }
        this._bind();
    }

    _bind() {
        this.input.addEventListener('input', () => {
            this.value = null;
            this.codeEl.textContent = '';
            this.onChange(null);
            const q = this.input.value.trim();
            if (!q) {
                this._hide();
                return;
            }
            clearTimeout(this.debounceTimer);
            this.debounceTimer = setTimeout(() => this._search(q), 130);
        });
        this.input.addEventListener('focus', () => {
            const q = this.input.value.trim();
            if (q && !this.value) this._search(q);
            else if (this.items.length) this._show();
        });
        this.input.addEventListener('blur', () => {
            setTimeout(() => this._hide(), 160);
        });
        this.input.addEventListener('keydown', (e) => {
            if (this.dropdown.hidden) {
                if (e.key === 'ArrowDown' && this.input.value.trim()) this._search(this.input.value.trim());
                return;
            }
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                this.activeIndex = Math.min(this.items.length - 1, this.activeIndex + 1);
                this._renderDropdown();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                this.activeIndex = Math.max(0, this.activeIndex - 1);
                this._renderDropdown();
            } else if (e.key === 'Enter') {
                if (this.items.length) {
                    e.preventDefault();
                    const pick = this.items[this.activeIndex >= 0 ? this.activeIndex : 0];
                    this.pick(pick);
                }
            } else if (e.key === 'Escape') {
                this._hide();
            }
        });
    }

    async _search(q) {
        const seq = ++this.seq;
        try {
            const data = await api(`/api/stations/search?q=${encodeURIComponent(q)}`);
            if (seq !== this.seq) return;
            this.items = data.items || [];
            this.activeIndex = this.items.length ? 0 : -1;
            this._renderDropdown();
            this._show();
        } catch {
            if (seq !== this.seq) return;
            this.items = [];
            this._renderDropdown('搜索失败，请检查本地服务');
            this._show();
        }
    }

    _renderDropdown(emptyText) {
        if (emptyText) {
            this.dropdown.innerHTML = `<div class="sp-empty">${esc(emptyText)}</div>`;
            return;
        }
        if (!this.items.length) {
            this.dropdown.innerHTML = `<div class="sp-empty">未找到匹配车站，试试中文站名或拼音</div>`;
            return;
        }
        this.dropdown.innerHTML =
            this.items
                .map(
                    (item, idx) => `
                <div class="sp-item ${idx === this.activeIndex ? 'active' : ''}" data-idx="${idx}">
                  <span class="name">${esc(item.name)}</span>
                  <span class="city">${esc(item.city || '')}</span>
                  <span class="code">${esc(item.code)}</span>
                </div>`
                )
                .join('') +
            `<div class="sp-hint">支持中文、拼音、首字母与三字码，例如“北京南 / beijingnan / VNP”</div>`;
        this.dropdown.querySelectorAll('.sp-item').forEach((node) => {
            node.addEventListener('mousedown', (e) => {
                e.preventDefault();
                const idx = Number(node.dataset.idx);
                if (this.items[idx]) this.pick(this.items[idx]);
            });
        });
    }

    _show() {
        this.dropdown.hidden = false;
    }

    _hide() {
        this.dropdown.hidden = true;
    }

    pick(item) {
        this.value = { code: item.code, name: item.name };
        this.input.value = item.name;
        this.codeEl.textContent = item.code;
        this._hide();
        this.onChange(this.value);
    }

    setValue(ref, options = {}) {
        const { silent = false } = options;
        if (ref && ref.code) {
            this.value = { code: ref.code, name: ref.name || ref.code };
            this.input.value = this.value.name;
            this.codeEl.textContent = this.value.code;
        } else {
            this.value = null;
            this.input.value = '';
            this.codeEl.textContent = '';
        }
        this._hide();
        if (!silent) this.onChange(this.value);
    }

    getValue() {
        return this.value;
    }

    focus() {
        this.input.focus();
    }
}

export function createStationField(options = {}) {
    const { label = '', value = null, placeholder = '', allowEmpty = false, onChange = () => {} } = options;
    const field = document.createElement('div');
    field.className = 'qfield';
    const labelEl = document.createElement('label');
    labelEl.textContent = label;
    field.appendChild(labelEl);
    const picker = new StationPicker({ value, placeholder, allowEmpty, onChange, ariaLabel: label || '车站' });
    field.appendChild(picker.el);
    return { field, picker };
}

// 可多选的车站输入框：已选车站显示为标签，输入框可连续搜索添加多个车站
export class StationMultiPicker {
    constructor(options = {}) {
        const {
            value = [],
            placeholder = '车站 / 拼音 / 三字码',
            onChange = () => {},
            ariaLabel = '车站',
        } = options;
        this.onChange = onChange;
        this.placeholder = placeholder;
        this.values = [];
        this.items = [];
        this.activeIndex = -1;
        this.seq = 0;
        this.debounceTimer = null;

        this.el = document.createElement('div');
        this.el.className = 'station-multi';
        this.el.innerHTML = `
          <div class="msp-chips" hidden></div>
          <input type="text" class="msp-input" autocomplete="off" spellcheck="false" aria-label="${esc(ariaLabel)}" placeholder="${esc(placeholder)}">
          <div class="sp-dropdown" hidden></div>`;
        this.chipsEl = this.el.querySelector('.msp-chips');
        this.input = this.el.querySelector('input');
        this.dropdown = this.el.querySelector('.sp-dropdown');
        this._bind();
        if (Array.isArray(value) && value.length) this.setValue(value, { silent: true });
    }

    _bind() {
        this.chipsEl.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-msp-remove]');
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            const idx = Number(btn.dataset.mspRemove);
            if (!Number.isFinite(idx) || idx < 0 || idx >= this.values.length) return;
            this.values.splice(idx, 1);
            this._renderChips();
            this._emit();
        });
        this.input.addEventListener('input', () => {
            const q = this.input.value.trim();
            if (!q) {
                this._hide();
                return;
            }
            clearTimeout(this.debounceTimer);
            this.debounceTimer = setTimeout(() => this._search(q), 130);
        });
        this.input.addEventListener('focus', () => {
            const q = this.input.value.trim();
            if (q) this._search(q);
        });
        this.input.addEventListener('blur', () => {
            setTimeout(() => this._hide(), 160);
        });
        this.input.addEventListener('keydown', (e) => {
            if (this.dropdown.hidden) {
                if (e.key === 'ArrowDown' && this.input.value.trim()) {
                    this._search(this.input.value.trim());
                } else if (e.key === 'Backspace' && !this.input.value.trim() && this.values.length) {
                    this.values.pop();
                    this._renderChips();
                    this._emit();
                }
                return;
            }
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                this.activeIndex = Math.min(this.items.length - 1, this.activeIndex + 1);
                this._renderDropdown();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                this.activeIndex = Math.max(0, this.activeIndex - 1);
                this._renderDropdown();
            } else if (e.key === 'Enter') {
                if (this.items.length) {
                    e.preventDefault();
                    const pick = this.items[this.activeIndex >= 0 ? this.activeIndex : 0];
                    this.pick(pick);
                }
            } else if (e.key === 'Escape') {
                this._hide();
            }
        });
    }

    async _search(q) {
        const seq = ++this.seq;
        try {
            const data = await api(`/api/stations/search?q=${encodeURIComponent(q)}`);
            if (seq !== this.seq) return;
            this.items = data.items || [];
            this.activeIndex = this.items.length ? 0 : -1;
            this._renderDropdown();
            if (this.input.value.trim()) this._show();
        } catch {
            if (seq !== this.seq) return;
            this.items = [];
            this._renderDropdown('搜索失败，请检查本地服务');
            this._show();
        }
    }

    _renderDropdown(emptyText) {
        if (emptyText) {
            this.dropdown.innerHTML = `<div class="sp-empty">${esc(emptyText)}</div>`;
            return;
        }
        if (!this.items.length) {
            this.dropdown.innerHTML = `<div class="sp-empty">未找到匹配车站，试试中文站名或拼音</div>`;
            return;
        }
        const chosen = new Set(this.values.map((v) => v.code));
        this.dropdown.innerHTML =
            this.items
                .map(
                    (item, idx) => `
                <div class="sp-item ${idx === this.activeIndex ? 'active' : ''}" data-idx="${idx}">
                  <span class="name">${esc(item.name)}</span>
                  <span class="city">${esc(item.city || '')}</span>
                  <span class="code">${esc(item.code)}${chosen.has(item.code) ? ' ✓' : ''}</span>
                </div>`
                )
                .join('') + `<div class="sp-hint">点选可连续添加多个车站，支持中文、拼音与三字码</div>`;
        this.dropdown.querySelectorAll('.sp-item').forEach((node) => {
            node.addEventListener('mousedown', (e) => {
                e.preventDefault();
                const idx = Number(node.dataset.idx);
                if (this.items[idx]) this.pick(this.items[idx]);
            });
        });
    }

    _show() {
        this.dropdown.hidden = false;
    }

    _hide() {
        this.dropdown.hidden = true;
    }

    _renderChips() {
        this.chipsEl.hidden = this.values.length === 0;
        this.chipsEl.innerHTML = this.values
            .map(
                (v, idx) =>
                    `<span class="msp-chip">${esc(v.name)}<button type="button" data-msp-remove="${idx}" aria-label="移除 ${esc(v.name)}">×</button></span>`
            )
            .join('');
        this.input.placeholder = this.values.length ? '继续添加…' : this.placeholder;
    }

    _emit() {
        this.onChange(this.values.map((v) => ({ ...v })));
    }

    pick(item) {
        if (!item || !item.code) return;
        const ref = { code: item.code, name: item.name || item.code };
        if (!this.values.some((v) => v.code === ref.code)) {
            this.values.push(ref);
            this._renderChips();
            this._emit();
        }
        this.input.value = '';
        this._hide();
        this.input.focus();
    }

    setValue(list, options = {}) {
        const { silent = false } = options;
        const arr = Array.isArray(list) ? list : list && list.code ? [list] : [];
        this.values = [];
        const seen = new Set();
        for (const item of arr) {
            if (!item || !item.code || seen.has(item.code)) continue;
            seen.add(item.code);
            this.values.push({ code: item.code, name: item.name || item.code });
        }
        this.input.value = '';
        this._renderChips();
        this._hide();
        if (!silent) this._emit();
    }

    getValue() {
        return this.values.map((v) => ({ ...v }));
    }

    focus() {
        this.input.focus();
    }
}

export function createMultiStationField(options = {}) {
    const { label = '', value = [], placeholder = '', onChange = () => {} } = options;
    const field = document.createElement('div');
    field.className = 'qfield multi-station-field';
    const labelEl = document.createElement('label');
    labelEl.textContent = label;
    field.appendChild(labelEl);
    const picker = new StationMultiPicker({ value, placeholder, onChange, ariaLabel: label || '车站' });
    field.appendChild(picker.el);
    return { field, picker };
}
