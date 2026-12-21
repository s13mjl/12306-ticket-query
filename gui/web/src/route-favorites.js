import { state } from './state.js';
import { esc } from './ui.js';

let activeMenu = null;

export function closeActiveRouteFavoritesMenu() {
    if (!activeMenu) return;
    const menu = activeMenu;
    activeMenu = null;
    menu.close();
}

const FAVORITE_KINDS = {
    routes: {
        title: '我的收藏路线',
        empty: '还没有收藏路线。先在查询栏点击「收藏路线」保存当前路线，之后可在这里一键填入。',
        renderItem: (route) => `<span class="rfp-route">${esc(route.from.name)} → ${esc(route.to.name)}</span>
                        <span class="rfp-codes">${esc(route.from.code)} → ${esc(route.to.code)}</span>`,
    },
    trains: {
        title: '我的收藏车次',
        empty: '还没有收藏车次。先在时刻表「车次」模式点击「收藏车次」，或在直达余票结果里收藏车次。',
        renderItem: (train) => {
            const route =
                train.from && train.to ? `${train.from.name} → ${train.to.name}` : '车次时刻表';
            return `<span class="rfp-route">${esc(train.trainCode)}</span><span class="rfp-codes">${esc(route)}</span>`;
        },
    },
    stations: {
        title: '我的收藏车站',
        empty: '还没有收藏车站。先在时刻表「车站」模式选择车站后点击「收藏车站」。',
        renderItem: (station) =>
            `<span class="rfp-route">${esc(station.name)}</span><span class="rfp-codes">${esc(station.code)}</span>`,
    },
};

/**
 * 在按钮旁弹出「我的收藏路线」列表；点击某条路线后回调填入出发/到达站。
 */
export function openRouteFavoritesMenu(anchor, onPick) {
    openFavoritesMenu(anchor, 'routes', onPick);
}

/**
 * 按收藏类型（routes / trains / stations）弹出各自独立的收藏列表；三种收藏互不混排。
 */
export function openFavoritesMenu(anchor, kind, onPick) {
    const def = FAVORITE_KINDS[kind] || FAVORITE_KINDS.routes;
    if (activeMenu && activeMenu.anchor === anchor) {
        activeMenu.close();
        return;
    }
    closeActiveRouteFavoritesMenu();
    const items = state.favorites?.[kind] || [];
    const popup = document.createElement('div');
    popup.className = 'route-fav-pop';
    const content = items.length
        ? `<div class="rfp-list">${items
              .map(
                  (item) =>
                      `<button type="button" class="rfp-item" data-id="${esc(item.id)}">${def.renderItem(item)}</button>`
              )
              .join('')}</div>`
        : `<div class="rfp-empty">${def.empty}</div>`;
    popup.innerHTML = `<div class="rfp-title">${def.title}${items.length ? `（${items.length}）` : ''}</div>${content}`;
    document.body.appendChild(popup);

    const rect = anchor.getBoundingClientRect();
    const width = 252;
    const height = popup.offsetHeight;
    let left = rect.left;
    if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
    left = Math.max(8, left);
    let top = rect.bottom + 4;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 4);
    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;

    const onDocDown = (event) => {
        if (popup.contains(event.target) || anchor.contains(event.target)) return;
        close();
    };
    const onKeyDown = (event) => {
        if (event.key === 'Escape') {
            close();
            anchor.focus();
        }
    };
    function close() {
        if (!popup.isConnected) return;
        popup.remove();
        document.removeEventListener('mousedown', onDocDown, true);
        document.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('resize', close);
        window.removeEventListener('scroll', close);
        if (activeMenu && activeMenu.anchor === anchor) activeMenu = null;
    }
    popup.addEventListener('click', (event) => {
        const itemEl = event.target.closest('.rfp-item');
        if (!itemEl) return;
        const item = items.find((r) => r.id === itemEl.dataset.id);
        if (!item) return;
        close();
        onPick?.(item);
    });
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close);
    activeMenu = { anchor, close };
}
