// ==========================================
// 0. App config, session & API helpers (loaded first)
// ==========================================

const APP_CONFIG = window.APP_BOOTSTRAP?.config || {};
const AppSession = { user: null, csrf: '', needsSetup: false, registrationOpen: true };

const nativeFetch = window.fetch.bind(window);

function isSameOrigin(url) {
    try {
        return new URL(url, window.location.href).origin === window.location.origin;
    } catch (error) {
        return false;
    }
}

// Every same-origin state-changing request carries the session's CSRF token.
window.fetch = async function appFetch(input, init = {}) {
    const url = typeof input === 'string' ? input : input?.url;
    const method = String(init.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
    const sameOrigin = isSameOrigin(url);
    const options = { ...init, credentials: sameOrigin ? 'same-origin' : init.credentials };
    if (sameOrigin && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        if (!AppSession.csrf) await refreshSession();
        options.headers = new Headers(init.headers || {});
        options.headers.set('X-CSRF-Token', AppSession.csrf);
    }
    let response = await nativeFetch(input, options);
    if (sameOrigin && response.status === 400 && !init.__retried) {
        const payload = await response.clone().json().catch(() => ({}));
        if (payload.code === 'csrf') {
            const wasSignedIn = Boolean(AppSession.user);
            await refreshSession();
            if (wasSignedIn && !AppSession.user) askToSignInAgain();
            return appFetch(input, { ...init, __retried: true });
        }
    }
    if (sameOrigin && response.status === 401 && AppSession.user) {
        // Signed out on the server (expired, or the password was changed elsewhere): ask to sign in again
        // on the same page, so nothing half-written is lost. A wrong password is a 401 too, without the code.
        const payload = await response.clone().json().catch(() => ({}));
        if (payload.code === 'auth_required' && AppSession.user) askToSignInAgain();
    }
    return response;
};

function askToSignInAgain() {
    AppSession.user = null;
    AppSession.expired = true;
    // a form that is open lies above everything else on the page: the login card has to go inside it
    const form = [...document.querySelectorAll('dialog[open]')].pop();
    if (form) form.append(document.getElementById('login-overlay'));
    openLogin();
    const name = document.getElementById('username');
    if (!name.value) name.value = AppSession.lastName || '';
    if (name.value && matchMedia('(hover: hover)').matches) setTimeout(() => document.getElementById('login-password').focus(), 80);
    const note = document.getElementById('login-error');
    note.innerText = '登入過期了，請再登入一次。';
    note.style.display = 'block';
}

// Back on this tab after a while: find out now, not after something is written.
document.addEventListener('visibilitychange', async () => {
    if (document.hidden || !AppSession.user) return;
    await refreshSession().catch(() => null);
    if (!AppSession.user) askToSignInAgain();
});

async function refreshSession() {
    const response = await nativeFetch('/api/me', { credentials: 'same-origin' });
    if (!response.ok) throw new Error('連不上網站，請檢查網路再試一次'); // a server hiccup is not a sign-out
    const data = await response.json();
    AppSession.csrf = data.csrf_token || '';
    return applySession(data);
}

function applySession(data) {
    AppSession.user = data.user || null;
    if (AppSession.user) AppSession.lastName = AppSession.user.username;
    AppSession.needsSetup = Boolean(data.needs_setup);
    AppSession.registrationOpen = data.registration_open !== false;
    return AppSession;
}

async function apiJson(url, options = {}) {
    const init = { ...options };
    if (init.body && typeof init.body !== 'string' && !(init.body instanceof FormData)) {
        init.headers = { 'Content-Type': 'application/json', ...(init.headers || {}) };
        init.body = JSON.stringify(init.body);
    }
    let response;
    try {
        response = await fetch(url, init);
    } catch (cause) { // the browser's own message is English ("Failed to fetch")
        throw Object.assign(new Error('連不上網站，請檢查網路再試一次'), { status: 0, cause });
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.error || (response.status === 413 ? '檔案太大了' : '網站出了點問題，請再試一次'));
        error.status = response.status;
        error.payload = data;
        throw error;
    }
    return data;
}

function currentRole() {
    return AppSession.user?.role || null;
}

function getCurrentUsername() {
    return AppSession.user?.username || '';
}

function isCaptainRole() {
    return currentRole() === 'captain';
}

function applyRoleClasses(role) {
    document.body.classList.toggle('role-member', role === 'member');
    document.body.classList.toggle('role-captain', role === 'captain');
    document.body.classList.toggle('role-guest', !role);
}

// ---- team config helpers -------------------------------------------------
function configSlots() {
    const slots = APP_CONFIG.venue?.slots;
    return Array.isArray(slots) && slots.length ? slots : [
        { key: 'slot1', label: '18:00-20:00', start_hour: 18, end_hour: 20 },
        { key: 'slot2', label: '20:00-22:00', start_hour: 20, end_hour: 22 },
    ];
}

function configSlotKeys() {
    return configSlots().map((slot) => slot.key);
}

function slotKeyForTime(timeLabel) {
    const match = String(timeLabel || '').match(/(\d{1,2})/);
    if (!match) return null;
    const hour = Number(match[1]);
    const slot = configSlots().find((item) => item.start_hour <= hour && hour < item.end_hour);
    return slot ? slot.key : null;
}

function slotLabel(slotKey) {
    return configSlots().find((slot) => slot.key === slotKey)?.label || slotKey;
}

function slotIndexOf(timeOrKey) {
    const slots = configSlots();
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    let index = slots.findIndex((slot) => slot.key === timeOrKey || compact(slot.label) === compact(timeOrKey));
    if (index < 0) {
        const key = slotKeyForTime(String(timeOrKey || ''));
        index = slots.findIndex((slot) => slot.key === key);
    }
    return index;
}

// 前半 / 後半 for two practice slots, 第 N 段 otherwise. Accepts a slot label ("18:00-20:00") or key.
function slotHalfLabel(timeOrKey) {
    const slots = configSlots();
    const index = slotIndexOf(timeOrKey);
    if (index < 0) return '';
    if (slots.length === 2) return index === 0 ? '前半' : '後半';
    return `第${index + 1}段`;
}

function configLotteryCourts() {
    const courts = APP_CONFIG.venue?.lottery_courts;
    return Array.isArray(courts) && courts.length ? courts : ['Court 4', 'Court 5', 'Court 6', 'Court 7'];
}

function configAccountLabels() {
    const accounts = APP_CONFIG.lottery?.accounts;
    return Array.isArray(accounts) && accounts.length ? accounts.map((item) => item.label) : ['A', 'B', 'C', 'D', 'E'];
}

function configTicketsPerAccount() {
    return Number(APP_CONFIG.lottery?.tickets_per_account) || 10;
}

function configMaxTicketsPerPool() {
    return Number(APP_CONFIG.lottery?.max_tickets_per_pool) || 5;
}

function configTotalTickets() {
    return configAccountLabels().length * configTicketsPerAccount();
}

function configPracticeWeekdays() {
    const days = APP_CONFIG.lottery?.practice_weekdays;
    return Array.isArray(days) && days.length ? days : [0, 4];
}

function courtShortLabel(court) {
    const match = String(court || '').match(/(\d+)/);
    return match ? `場 ${match[1]}` : String(court || '');
}

// ---- toast notifications ---------------------------------------------------
// "It didn't load", with a way to try again. `retry` is the code its button runs.
function loadFailedHtml(message, retry) {
    return `<div class="empty-state"><i class="fas fa-cloud" aria-hidden="true"></i><strong>載入失敗</strong><p>${escapeHtml(message || '')}</p><button type="button" class="court-btn" onclick="${retry}">再試一次</button></div>`;
}

function showToast(message, type = 'info', timeout = type === 'error' ? 5000 : 3200) {
    let host = document.getElementById('toast-host');
    if (!host) {
        host = document.createElement('div');
        host.id = 'toast-host';
        host.className = 'toast-host';
        host.setAttribute('role', 'status');
        host.setAttribute('aria-live', 'polite');
        document.body.appendChild(host);
    }
    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    toast.innerHTML = `<i class="fas ${{ success: 'fa-check-circle', error: 'fa-exclamation-circle' }[type] || 'fa-info-circle'}" aria-hidden="true"></i><span></span>`;
    toast.lastElementChild.textContent = message;
    while (host.children.length > 2) host.firstElementChild.remove();
    host.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    setTimeout(() => {
        toast.classList.remove('is-visible');
        setTimeout(() => toast.remove(), 300);
    }, timeout);
}

function todayIso() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
