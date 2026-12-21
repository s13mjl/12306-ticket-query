import { state } from './state.js';
import { esc } from './ui.js';

let activeMenu = null;

export function closeActiveRouteFavoritesMenu() {
    if (!activeMenu) return;
    const menu = activeMenu;
    activeMenu = null;
    menu.close();
}

/**
 * 在按钮旁弹出「我的收藏路线」列表；点击某条路线后回调填入出发/到达站。
 */
export function openRouteFavoritesMenu(anchor, onPick) {
    if (activeMenu && activeMenu.anchor === anchor) {
        activeMenu.close();
        return;
    }
    closeActiveRouteFavoritesMenu();
    const routes = state.favorites?.routes || [];
    const popup = document.createElement('div');
    popup.className = 'route-fav-pop';
    const content = routes.length
        ? `<div class="rfp-list">${routes
              .map(
                  (route) =>
                      `<button type="button" class="rfp-item" data-id="${esc(route.id)}">
                        <span class="rfp-route">${esc(route.from.name)} → ${esc(route.to.name)}</span>
                        <span class="rfp-codes">${esc(route.from.code)} → ${esc(route.to.code)}</span>
                      </button>`
              )
              .join('')}</div>`
        : `<div class="rfp-empty">还没有收藏路线。先在查询栏点击「收藏路线」保存当前路线，之后可在这里一键填入。</div>`;
    popup.innerHTML = `<div class="rfp-title">我的收藏路线${routes.length ? `（${routes.length}）` : ''}</div>${content}`;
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
        const item = event.target.closest('.rfp-item');
        if (!item) return;
        const route = routes.find((r) => r.id === item.dataset.id);
        if (!route) return;
        close();
        onPick?.(route);
    });
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close);
    activeMenu = { anchor, close };
}
