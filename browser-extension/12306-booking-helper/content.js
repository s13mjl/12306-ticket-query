// 配合 12306 查票桌面工具使用：
// 当 12306 车票查询页的 URL 带 lx_train=车次（如 &lx_train=G2905）时，
// 等车次列表渲染出来后，自动点击该车次那一行的「预订」按钮（等价于在 12306 页面手动点一次）。
(() => {
    'use strict';

    const TRAIN_PARAM = 'lx_train';
    const params = new URLSearchParams(window.location.search);
    const wanted = String(params.get(TRAIN_PARAM) || '').trim().toUpperCase();
    if (!wanted) return;

    // 从订单填写页（乘客信息页）点浏览器「返回」回到列表时，不要再自动点一次预订
    const navEntry = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
    if (navEntry && navEntry.type === 'back_forward') return;

    let clicked = false;
    let mutations = 0;
    const MAX_MUTATIONS = 2000;

    function findBookButton(code) {
        // 12306 车次列表：#queryLeftTable 里每个车次有一行隐藏的 <tr datatran="车次">（价格行），
        // 它的上一行是车次行，里面有「预订」链接 <a class="btn72">。
        const rows = document.querySelectorAll('#queryLeftTable tr[datatran]');
        for (const row of rows) {
            if (String(row.getAttribute('datatran') || '').trim().toUpperCase() !== code) continue;
            const mainRow = row.previousElementSibling;
            if (!mainRow) continue;
            const btn = mainRow.querySelector('a.btn72');
            if (btn) return btn;
        }
        // 兜底：按车次行文本是否以车次号开头匹配
        const buttons = document.querySelectorAll('#queryLeftTable a.btn72');
        for (const btn of buttons) {
            const tr = btn.closest('tr');
            const text = (tr ? tr.textContent : '').replace(/\s+/g, '');
            if (text.startsWith(code)) return btn;
        }
        return null;
    }

    function tryBook() {
        if (clicked) return;
        const btn = findBookButton(wanted);
        if (!btn) return;
        clicked = true;
        btn.click();
    }

    const observer = new MutationObserver(() => {
        mutations++;
        tryBook();
        if (clicked || mutations > MAX_MUTATIONS) observer.disconnect();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    tryBook();
})();