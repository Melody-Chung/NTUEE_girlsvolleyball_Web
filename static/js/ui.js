// ==========================================
// Shared interaction layer: in-page confirm / prompt dialogs, overlay behaviour
// (Escape, click outside, focus), page addresses (#section) with Back / Forward,
// keyboard access for the menu, and the phone tab bar.
// ==========================================

// ---- confirm / prompt ------------------------------------------------------
// uiConfirm('刪除這篇貼文？照片和留言也會一起刪除。') -> Promise<boolean>
// The first sentence becomes the title, the rest the explanation.
const UI_DANGER_WORDS = /^(?:確定要?)?(?:永久)?(刪除|移除|清空|清除|捨棄|中斷)/;

function uiSplitMessage(message) {
    const text = String(message || '').trim();
    const match = text.match(/^([^？?\n]*[？?])\s*([\s\S]*)$/);
    return match ? { title: match[1], body: match[2].trim() } : { title: text, body: '' };
}

function uiDialog({ title, body = '', ok = '確定', cancel = '取消', danger = false, field = null }) {
    return new Promise((resolve) => {
        const dialog = document.createElement('dialog');
        dialog.className = `ui-dialog${field?.multiline ? ' ui-dialog--wide' : ''}`;
        const fieldHtml = !field ? '' : (field.multiline
            ? `<textarea class="ui-dialog__input" rows="${field.rows || 10}" placeholder="${escapeHtml(field.placeholder || '')}" aria-label="${escapeHtml(field.label || title)}"></textarea>`
            : `<input class="ui-dialog__input" type="${field.type || 'text'}" autocomplete="${field.autocomplete || 'off'}" placeholder="${escapeHtml(field.placeholder || '')}" aria-label="${escapeHtml(field.label || title)}">`);
        dialog.innerHTML = `
            <form method="dialog" class="ui-dialog__form">
                <h3 class="ui-dialog__title">${escapeHtml(title)}</h3>
                ${body ? `<p class="ui-dialog__body">${escapeHtml(body)}</p>` : ''}
                ${fieldHtml}
                <div class="ui-dialog__actions">
                    ${cancel ? `<button type="button" class="court-btn" data-cancel>${escapeHtml(cancel)}</button>` : ''}
                    <button type="submit" class="court-btn ${danger ? 'ui-dialog__danger' : 'court-btn--primary'}">${escapeHtml(ok)}</button>
                </div>
            </form>`;
        document.body.appendChild(dialog);
        const input = dialog.querySelector('.ui-dialog__input');
        if (input) input.value = field.value || '';
        let result = field ? null : false;
        dialog.querySelector('form').addEventListener('submit', () => { result = field ? input.value : true; });
        dialog.querySelector('[data-cancel]')?.addEventListener('click', () => dialog.close());
        // a click that starts and ends on the backdrop closes it (dragging a text selection out doesn't)
        let downOnBackdrop = false;
        dialog.addEventListener('pointerdown', (event) => { downOnBackdrop = event.target === dialog; });
        dialog.addEventListener('click', (event) => { if (event.target === dialog && downOnBackdrop && !field?.multiline) dialog.close(); });
        dialog.addEventListener('close', () => { dialog.remove(); resolve(result); }, { once: true });
        dialog.showModal();
        if (input) { input.focus(); if (!field.multiline) input.select(); } else dialog.querySelector(danger && cancel ? '[data-cancel]' : 'button[type="submit"]').focus();
    });
}

function uiConfirm(message, options = {}) {
    const { title, body } = uiSplitMessage(message);
    const danger = options.danger ?? UI_DANGER_WORDS.test(title);
    const ok = options.ok || (danger ? title.match(UI_DANGER_WORDS)?.[1] : '') || '確定';
    return uiDialog({ title, body, ...options, danger, ok });
}

// Resolves to the text, or null when cancelled.
function uiPrompt(title, options = {}) {
    const { value, placeholder, type, multiline, rows, autocomplete, label, ...rest } = options;
    return uiDialog({ title, ok: '儲存', ...rest, field: { value, placeholder, type, multiline, rows, autocomplete, label } });
}

// A dialog with its own form. onSubmit(form) may be async; throw to keep it open and show the message.
// extra: { label, danger, run(form) } adds a button on the left (e.g. 刪除); run returns true to close.
function uiSheet({ title, lead = '', html, ok = '儲存', extra = null, onSubmit, onOpen }) {
    const dialog = document.createElement('dialog');
    dialog.className = 'ui-dialog ui-dialog--wide ui-sheet';
    dialog.innerHTML = `
        <form class="ui-dialog__form" novalidate>
            <div class="ui-sheet__head"><div><h3 class="ui-dialog__title">${escapeHtml(title)}</h3>${lead ? `<p class="ui-dialog__body">${escapeHtml(lead)}</p>` : ''}</div>
                <button type="button" class="ui-close" data-cancel aria-label="關閉"><i class="fas fa-times"></i></button></div>
            <div class="ui-sheet__body">${html}</div>
            <p class="form-error" hidden></p>
            <div class="ui-dialog__actions">
                ${extra ? `<button type="button" class="court-btn ui-sheet__extra${extra.danger ? ' is-danger' : ''}" data-extra>${escapeHtml(extra.label)}</button>` : ''}
                <button type="button" class="court-btn" data-cancel>${ok ? '取消' : '關閉'}</button>
                ${ok ? `<button type="submit" class="court-btn court-btn--primary">${escapeHtml(ok)}</button>` : ''}
            </div>
        </form>`;
    document.body.appendChild(dialog);
    const form = dialog.querySelector('form');
    const error = dialog.querySelector('.form-error');
    let edited = false;
    form.addEventListener('input', () => { edited = true; error.hidden = true; });
    const dismiss = async () => {
        if (edited && !(await uiConfirm('捨棄剛剛的修改？', { ok: '捨棄', cancel: '繼續編輯' }))) return;
        dialog.close();
    };
    dialog.querySelectorAll('[data-cancel]').forEach((button) => button.addEventListener('click', dismiss));
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); dismiss(); });
    const run = async (button, task) => {
        button.disabled = true;
        try {
            if ((await task()) !== false) dialog.close();
        } catch (problem) {
            error.textContent = problem.message || '沒有成功，請再試一次。';
            error.hidden = false;
        } finally {
            button.disabled = false;
        }
    };
    form.addEventListener('submit', (event) => { event.preventDefault(); run(form.querySelector('[type="submit"]'), () => onSubmit(form)); });
    dialog.querySelector('[data-extra]')?.addEventListener('click', (event) => run(event.currentTarget, async () => (await extra.run(form)) === true));
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
    onOpen?.(form);
    // start in the first field, not on the ✕ (phones: on the dialog, so the keyboard stays down)
    dialog.tabIndex = -1;
    const start = form.querySelector('.ui-sheet__body [autofocus]')
        || (window.matchMedia('(hover: hover)').matches && uiFocusables(form.querySelector('.ui-sheet__body'))[0]) || dialog;
    start.focus({ preventScroll: true });
    if (/^(text|url|search|tel)$/.test(start.type) && start.value) start.setSelectionRange(start.value.length, start.value.length); // type on from the end
    return dialog;
}

// A form that just opened: start typing in it on a computer; on a phone the keyboard would cover it, so only bring it into view.
function focusField(selector, box = 'form') {
    const field = document.querySelector(selector);
    if (!field) return;
    if (window.matchMedia('(hover: hover)').matches) field.focus();
    else (field.closest(box) || field).scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// A pop-up panel that opens near the bottom of the screen scrolls into view.
document.addEventListener('toggle', (event) => {
    if (event.target.matches?.('details.ui-pop') && event.target.open) event.target.querySelector('.ui-pop__panel')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}, true);

// ---- overlays: Escape, click outside, focus --------------------------------
// The older dialogs are plain <div>s shown with an inline display. Watch them instead of touching
// every open/close function: focus moves in, Tab stays inside, Escape closes, focus goes back.
const UI_OVERLAYS = [
    { id: 'login-overlay', close: () => closeLogin(), outside: true },
    { id: 'change-password-overlay', close: () => closeChangePassword(), outside: true },
    { id: 'edit-announcement-overlay', close: () => closeEditAnnouncement(), outside: true },
    { id: 'lightbox-overlay', close: () => closeLightbox(), outside: false },
    { id: 'showcase-crop-modal', close: () => closeShowcaseCropModal(), outside: false },
];
const UI_FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function uiVisible(el) {
    return Boolean(el) && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
}

function uiFocusables(root) {
    return [...root.querySelectorAll(UI_FOCUSABLE)].filter(uiVisible);
}

function uiOpenOverlay() {
    return UI_OVERLAYS.filter((item) => uiVisible(document.getElementById(item.id))).pop() || null;
}

// Closing by accident must not lose what was typed.
async function uiCloseOverlay(item) {
    const el = document.getElementById(item.id);
    if (el.dataset.edited === 'true' && !(await uiConfirm('捨棄剛剛的修改？還沒儲存的內容會不見。', { ok: '捨棄', cancel: '繼續編輯' }))) return;
    item.close();
}

function uiInitOverlays() {
    UI_OVERLAYS.forEach((item) => {
        const el = document.getElementById(item.id);
        if (!el) return;
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        let open = false;
        let returnTo = null;
        let downOutside = false;
        new MutationObserver(() => {
            const now = uiVisible(el);
            if (now === open) return;
            open = now;
            if (open) {
                returnTo = document.activeElement;
                delete el.dataset.edited;
                const list = uiFocusables(el);
                const first = list.find((node) => /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName) && !/^(checkbox|range|file)$/.test(node.type))
                    || list.find((node) => node.getAttribute('aria-label') !== '關閉') || list[0];
                // phones: don't pop the keyboard up before the person has seen the dialog
                if (first && (window.matchMedia('(hover: hover)').matches || first.tagName === 'BUTTON')) first.focus({ preventScroll: true });
            } else if (returnTo?.isConnected && (document.activeElement === document.body || el.contains(document.activeElement))) {
                returnTo.focus({ preventScroll: true });
            }
        }).observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
        el.addEventListener('input', (event) => { if (event.target.tagName === 'TEXTAREA') el.dataset.edited = 'true'; });
        el.addEventListener('pointerdown', (event) => { downOutside = event.target === el; });
        el.addEventListener('click', (event) => { if (item.outside && event.target === el && downOutside) uiCloseOverlay(item); });
    });

    document.addEventListener('keydown', (event) => {
        if (document.querySelector('dialog[open]')) return; // native dialogs handle themselves
        const item = uiOpenOverlay();
        if (event.key === 'Escape') {
            if (item) { event.preventDefault(); uiCloseOverlay(item); return; }
            uiClosePopups();
            return;
        }
        if (event.key === 'Tab' && item) {
            const list = uiFocusables(document.getElementById(item.id));
            if (!list.length) return;
            const first = list[0];
            const last = list[list.length - 1];
            const inside = list.includes(document.activeElement);
            if (event.shiftKey && (!inside || document.activeElement === first)) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && (!inside || document.activeElement === last)) { event.preventDefault(); first.focus(); }
        }
    });
    // small pop-up panels (<details class="ui-pop">) close when clicking elsewhere
    document.addEventListener('click', (event) => {
        document.querySelectorAll('details.ui-pop[open], details.mb-auto[open]').forEach((el) => { if (!event.composedPath().includes(el)) el.open = false; });
    });
}

function uiClosePopups() {
    document.querySelectorAll('details.ui-pop[open], details.mb-auto[open]').forEach((el) => { el.open = false; el.querySelector('summary')?.focus(); });
    document.getElementById('avatarMenu')?.classList.remove('active');
    if (typeof closeNotifications === 'function') closeNotifications();
    const app = document.getElementById('main-app');
    if (app && !app.classList.contains('sidebar-pinned')) closeSidebar();
}

// ---- page addresses ---------------------------------------------------------
// Every page has its own #address, so Back / Forward, bookmarks and shared links work.
const UI_PAGE_NAMES = {
    home: '', schedule: '場地', 'court-status': '場地', strategy: '投籤策略', videos: '動作分析', 'training-menu': '訓練菜單',
    matches: '比賽', lineup: '排隊形', posts: '貼文', 'team-data': '資料', 'team-videos': '影片', 'team-docs': '文件與連結',
    settings: '設定', approval: '帳號', team: '隊員', profile: '個人資料', game: '排球派對',
};
let uiPendingPage = ''; // asked for before logging in

function uiPageFromHash() {
    const id = decodeURIComponent(location.hash.slice(1));
    return Object.prototype.hasOwnProperty.call(UI_PAGE_NAMES, id) ? id : '';
}

function uiScroller() {
    return document.querySelector('.content-wrapper');
}

// Back closes what is on top of the page (a dialog, a photo, an open match, a game) before it changes the page.
let uiShownPage = '';

function uiLayer() {
    const dialog = [...document.querySelectorAll('dialog[open]')].pop();
    if (dialog) return () => { if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close(); };
    const overlay = uiOpenOverlay();
    if (overlay) return () => uiCloseOverlay(overlay);
    const app = document.getElementById('main-app');
    const sidebarOpen = app && !app.classList.contains('sidebar-pinned') && !app.classList.contains('sidebar-toggled');
    if (sidebarOpen || document.querySelector('details.ui-pop[open], #avatarMenu.active') || (typeof notifState !== 'undefined' && notifState.open)) return uiClosePopups;
    if (uiShownPage === 'matches' && matchState.current) return () => leaveMatch();
    if (uiShownPage === 'game' && typeof vbBackLayer === 'function') return vbBackLayer();
    return null;
}

function uiPageUrl(pageId) {
    return pageId === 'home' ? location.pathname + location.search : `#${pageId}`;
}

// The first page has nothing behind it, so Back would leave the site with a dialog still open: give it a step to go back to.
function uiGuardFirstPage() {
    if (history.state?.root && uiLayer()) history.pushState({ page: uiShownPage, y: uiScroller()?.scrollTop || 0 }, '', uiPageUrl(uiShownPage));
}

function uiRecordPage(pageId, { replace = false } = {}) {
    const url = uiPageUrl(pageId);
    const current = history.state?.page;
    if (current && current !== pageId && !replace) history.replaceState({ ...history.state, y: uiScroller()?.scrollTop || 0 }, '');
    if (replace || !current || current === pageId) history.replaceState({ page: pageId, y: 0, root: current ? history.state.root : true }, '', url);
    else history.pushState({ page: pageId, y: 0 }, '', url);
}

function uiPageShown(pageId) {
    uiShownPage = pageId;
    const team = APP_CONFIG.team?.name || '';
    const name = UI_PAGE_NAMES[pageId] || '';
    document.title = name ? `${name} · ${team}` : team;
    document.querySelectorAll('.tabbar [data-page]').forEach((el) => {
        const on = el.dataset.page.split(' ').includes(pageId);
        el.classList.toggle('is-active', on);
        if (on) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
    });
    document.body.dataset.page = resolveSection(pageId);
}

function uiInitRouter() {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    document.addEventListener('click', () => setTimeout(uiGuardFirstPage, 400));
    window.addEventListener('popstate', (event) => {
        const page = event.state?.page || uiPageFromHash() || 'home';
        const closeLayer = event.state ? uiLayer() : null;
        if (closeLayer) {
            history.pushState({ page: uiShownPage, y: uiScroller()?.scrollTop || 0 }, '', uiPageUrl(uiShownPage));
            closeLayer();
            return;
        }
        if (event.state?.root && page === uiShownPage) { // only the guard step was left: this press meant "leave"
            history.back();
            return;
        }
        const y = event.state?.y || 0;
        showSection(page, { fromHistory: true });
        // the page may still be filling in: put the scroll back as soon as there is room for it
        [0, 120, 400].forEach((ms) => setTimeout(() => { const box = uiScroller(); if (box && y && Math.abs(box.scrollTop - y) > 4) box.scrollTop = y; }, ms));
    });
}

// ---- keyboard access for the sidebar ---------------------------------------
function uiInitMenuKeys() {
    document.querySelectorAll('.menu-list > li[data-section]').forEach((li) => {
        li.tabIndex = 0;
        li.setAttribute('role', 'link');
        li.addEventListener('keydown', (event) => {
            if (event.target !== li || (event.key !== 'Enter' && event.key !== ' ')) return;
            event.preventDefault();
            li.click();
        });
    });
}

document.addEventListener('DOMContentLoaded', () => {
    uiInitOverlays();
    uiInitRouter();
    uiInitMenuKeys();
});

// Phone tab bar: tapping the page you are on goes back to its top.
function uiTab(page) {
    if (document.body.dataset.page === resolveSection(page)) uiScroller()?.scrollTo({ top: 0, behavior: 'smooth' });
    else showSection(page);
}
