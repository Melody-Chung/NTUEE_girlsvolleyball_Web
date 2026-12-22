// ==========================================
// 1. Initialization and Layout Navigation
// ==========================================

const LAST_SECTION_KEY = 'vbt_last_section';
const SIDEBAR_TOGGLED_KEY = 'vbt_sidebar_toggled';
const SIDEBAR_PINNED_KEY = 'vbt_sidebar_pinned';
const THEME_MODE_KEY = 'vbt_theme_mode';
const sectionLoadState = {};

document.addEventListener('DOMContentLoaded', async () => {
    applySavedSidebarState();
    applySavedThemeMode();
    applyTeamBranding();
    initializeCompatibilityFallbacks();

    if (window.APP_BOOTSTRAP?.session) {
        applySession(window.APP_BOOTSTRAP.session);
    } else {
        await refreshSession().catch((error) => console.error('Failed to load session', error));
    }
    const role = currentRole();
    refreshUIByRole(role);
    if (AppSession.user) applyLoginUI(AppSession.user.username, role, { skipReload: true });
    const asked = uiPageFromHash();
    showSection(asked || getInitialSection(role), { replace: true });
    if (AppSession.needsSetup) openSetupWizard();
    if (role === 'captain') checkLotteryReminder();

    const sidebarBackdrop = document.getElementById('sidebar-backdrop');
    if (sidebarBackdrop) sidebarBackdrop.addEventListener('click', () => closeSidebar());
    initSidebarFlyouts();

    const appTitle = document.getElementById('app-title');
    if (appTitle) {
        appTitle.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            showSection('home');
        });
    }
});

function applyTeamBranding() {
    const team = APP_CONFIG.team || {};
    if (team.name) {
        document.title = team.name;
        document.querySelectorAll('[data-team-name]').forEach((el) => { el.textContent = team.name; });
    }
    if (team.accent_color && /^#[0-9a-f]{6}$/i.test(team.accent_color)) {
        const root = document.documentElement.style;
        root.setProperty('--accent-color', team.accent_color);
        root.setProperty('--brand', team.accent_color);
        root.setProperty('--accent-soft-bg', hexToRgba(team.accent_color, 0.12));
    }
}

async function checkLotteryReminder() {
    try {
        const reminder = await apiJson('/api/lottery_reminder');
        if (!reminder || !reminder.month_id) return;
        const dismissed = localStorage.getItem('vbt_reminder_dismissed');
        if (dismissed === `${reminder.month_id}:${reminder.created_at}`) return;
        const banner = document.getElementById('app-banner');
        if (!banner) return;
        banner.innerHTML = `<i class="fas fa-bell"></i><span>${escapeHtml(reminder.month_id)} 的抽籤快開始了，記得完成投籤分配並送出！</span>
            <button type="button" class="app-banner__action" onclick="showSection('strategy')">前往投籤</button>
            <button type="button" class="app-banner__close" aria-label="關閉" onclick="localStorage.setItem('vbt_reminder_dismissed', '${escapeHtml(reminder.month_id)}:${escapeHtml(reminder.created_at)}'); this.parentElement.hidden = true;">&times;</button>`;
        banner.hidden = false;
    } catch (error) {
        // reminders are optional
    }
}

function getActionButton(trigger) {
    // given the button itself: don't rely on focus, Safari doesn't focus a button that is clicked
    if (trigger instanceof Element) return trigger.closest('button') || trigger.querySelector('button[type="submit"]');
    if (trigger && trigger.currentTarget && trigger.currentTarget.tagName === 'BUTTON') return trigger.currentTarget;
    if (trigger && trigger.target && trigger.target.tagName === 'BUTTON') return trigger.target;
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') return document.activeElement;
    return null;
}

async function withButtonLoading(trigger, loadingText, task) {
    const button = getActionButton(trigger);
    const originalHtml = button ? button.innerHTML : '';

    if (button) {
        if (button.dataset.loading === 'true') return;
        button.dataset.loading = 'true';
        button.disabled = true;
        button.classList.add('is-loading');
        button.innerHTML = `<span class="btn-loading-spinner" aria-hidden="true"></span><span>${escapeHtml(loadingText)}</span>`;
    }

    try {
        return await task();
    } finally {
        if (button) {
            button.innerHTML = originalHtml;
            button.disabled = false;
            button.classList.remove('is-loading');
            delete button.dataset.loading;
        }
    }
}

function normalizeMonthString(value) {
    const normalized = String(value || '').trim();
    return /^\d{4}-\d{2}$/.test(normalized) ? normalized : '';
}

function normalizeDateString(value) {
    const normalized = String(value || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(normalized) ? normalized : '';
}

function applyTextInputFallback(inputId, format) {
    const input = document.getElementById(inputId);
    if (!input || input.type === format) return;

    input.placeholder = format === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD';
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.pattern = format === 'month' ? '\\d{4}-\\d{2}' : '\\d{4}-\\d{2}-\\d{2}';

    input.addEventListener('blur', () => {
        const normalized = format === 'month' ? normalizeMonthString(input.value) : normalizeDateString(input.value);
        if (!input.value || normalized) return;
        input.setCustomValidity(format === 'month' ? '請輸入 YYYY-MM' : '請輸入 YYYY-MM-DD');
        input.reportValidity();
    });

    input.addEventListener('input', () => {
        input.setCustomValidity('');
    });
}

function syncCustomCheckboxState(root = document) {
    root.querySelectorAll('.custom-checkbox').forEach((label) => {
        const input = label.querySelector('input[type="checkbox"]');
        if (!input) return;
        label.classList.toggle('is-checked', input.checked);
    });
}

function initializeCompatibilityFallbacks() {
    ['lottery-month-picker', 'probability-start-month', 'probability-end-month'].forEach((id) => {
        applyTextInputFallback(id, 'month');
    });

    ['config-start', 'config-end', 'strategy-date-picker'].forEach((id) => {
        applyTextInputFallback(id, 'date');
    });

    syncCustomCheckboxState();
    document.addEventListener('change', (event) => {
        if (!event.target.matches('.custom-checkbox input[type="checkbox"]')) return;
        const container = event.target.closest('.checkbox-grid') || document;
        syncCustomCheckboxState(container);
    });
}

// Role-based visibility is driven by CSS classes on <body>
// (see `.role-member` / `.role-captain` rules in style.css).
function refreshUIByRole(role) {
    applyRoleClasses(role);
}

function toggleSidebar() {
    const mainApp = document.getElementById('main-app');
    if (!mainApp) return;
    if (mainApp.classList.contains('sidebar-pinned')) {
        closeSidebar();
        syncSidebarPinButton();
        return;
    }
    const byKeyboard = document.activeElement?.matches(':focus-visible');
    mainApp.classList.toggle('sidebar-toggled');
    if (byKeyboard && !mainApp.classList.contains('sidebar-toggled')) { // carry on in the menu, not behind it
        setTimeout(() => document.querySelector('.menu-list li.active, .menu-list li')?.focus(), 60);
    }
    sessionStorage.setItem(SIDEBAR_TOGGLED_KEY, String(mainApp.classList.contains('sidebar-toggled')));
    syncSidebarPinButton();
    updateShowcaseCropGuide();
}

// Sidebar sub-items open beside their item (mouse/trackpad). Leaving the item keeps the panel for
// a moment, so moving diagonally over the next item still reaches it; another item with
// sub-items takes over at once.
const FLYOUT_GRACE_MS = 700;

function closeSidebarFlyouts(except = null) {
    document.querySelectorAll('.menu-list li.sub-open').forEach((li) => {
        if (li === except) return;
        clearTimeout(li._flyoutTimer);
        li.classList.remove('sub-open');
    });
}

function initSidebarFlyouts() {
    if (!window.matchMedia('(hover: hover)').matches) return;
    document.querySelectorAll('.menu-list li.has-sub').forEach((li) => {
        li.addEventListener('mouseenter', () => {
            clearTimeout(li._flyoutTimer);
            closeSidebarFlyouts(li);
            li.classList.add('sub-open');
        });
        li.addEventListener('mouseleave', () => {
            clearTimeout(li._flyoutTimer);
            li._flyoutTimer = setTimeout(() => li.classList.remove('sub-open'), FLYOUT_GRACE_MS);
        });
        li.querySelectorAll('.menu-sub button').forEach((button) => button.addEventListener('click', () => {
            button.blur();
            closeSidebarFlyouts();
        }));
    });
}

function closeSidebar() {
    closeSidebarFlyouts();
    const mainApp = document.getElementById('main-app');
    if (!mainApp || mainApp.classList.contains('sidebar-toggled')) return;
    if (document.querySelector('.sidebar')?.contains(document.activeElement)) document.querySelector('[aria-label="開關選單"]')?.focus({ preventScroll: true });
    if (mainApp.classList.contains('sidebar-pinned')) {
        mainApp.classList.remove('sidebar-pinned');
        localStorage.setItem(SIDEBAR_PINNED_KEY, 'false');
    }
    mainApp.classList.add('sidebar-toggled');
    sessionStorage.setItem(SIDEBAR_TOGGLED_KEY, 'true');
    syncSidebarPinButton();
    updateShowcaseCropGuide();
}

function applySavedSidebarState() {
    const mainApp = document.getElementById('main-app');
    if (!mainApp) return;
    const pinnedValue = localStorage.getItem(SIDEBAR_PINNED_KEY);
    const isPinned = pinnedValue === 'true';
    mainApp.classList.toggle('sidebar-pinned', isPinned);
    const savedValue = sessionStorage.getItem(SIDEBAR_TOGGLED_KEY);
    if (isPinned) {
        mainApp.classList.remove('sidebar-toggled');
        syncSidebarPinButton();
        return;
    }
    if (savedValue === null) {
        mainApp.classList.add('sidebar-toggled'); // 無紀錄時預設收合
        return;
    }
    mainApp.classList.toggle('sidebar-toggled', savedValue === 'true');
    syncSidebarPinButton();
}

function toggleSidebarPin() {
    const mainApp = document.getElementById('main-app');
    if (!mainApp) return;

    const shouldPin = !mainApp.classList.contains('sidebar-pinned');
    mainApp.classList.toggle('sidebar-pinned', shouldPin);
    localStorage.setItem(SIDEBAR_PINNED_KEY, String(shouldPin));

    if (shouldPin) {
        mainApp.classList.remove('sidebar-toggled');
        sessionStorage.setItem(SIDEBAR_TOGGLED_KEY, 'false');
    } else {
        mainApp.classList.add('sidebar-toggled');
        sessionStorage.setItem(SIDEBAR_TOGGLED_KEY, 'true');
    }

    syncSidebarPinButton();
    updateShowcaseCropGuide();
}

function hexToRgba(hex, alpha) {
    const normalized = String(hex || '').replace('#', '').trim();
    if (!/^[\da-fA-F]{6}$/.test(normalized)) return `rgba(0, 0, 0, ${alpha})`;
    const red = parseInt(normalized.slice(0, 2), 16);
    const green = parseInt(normalized.slice(2, 4), 16);
    const blue = parseInt(normalized.slice(4, 6), 16);
    return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function getCssVariableValue(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
}

function mixHex(colorA, colorB, ratio) {
    const normalize = (value) => String(value || '').replace('#', '').trim();
    const a = normalize(colorA);
    const b = normalize(colorB);
    if (!/^[\da-fA-F]{6}$/.test(a) || !/^[\da-fA-F]{6}$/.test(b)) return colorA || colorB || '#000000';
    const weight = Math.max(0, Math.min(1, Number(ratio) || 0));
    const mix = (index) => {
        const first = parseInt(a.slice(index, index + 2), 16);
        const second = parseInt(b.slice(index, index + 2), 16);
        return Math.round(first + ((second - first) * weight)).toString(16).padStart(2, '0');
    };
    return `#${mix(0)}${mix(2)}${mix(4)}`;
}

function syncSidebarPinButton() {
    const mainApp = document.getElementById('main-app');
    const pinButtons = document.querySelectorAll('.sidebar-pin-btn:not(.sidebar-theme-btn)');
    if (!mainApp || pinButtons.length === 0) return;

    const isPinned = mainApp.classList.contains('sidebar-pinned');
    pinButtons.forEach((pinButton) => {
        pinButton.classList.toggle('active', isPinned);
        pinButton.setAttribute('aria-pressed', String(isPinned));
        pinButton.title = isPinned ? '取消釘選側邊欄' : '釘選側邊欄';
    });
}

function applyThemeMode(mode) {
    const resolvedMode = mode === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.themeMode = resolvedMode;
    window.paintBrowserBar?.();
    localStorage.setItem(THEME_MODE_KEY, resolvedMode);
    syncThemeModeButton();
    refreshThemeSensitiveViews();
}

function applySavedThemeMode() {
    const savedMode = localStorage.getItem(THEME_MODE_KEY);
    applyThemeMode(savedMode === 'dark' ? 'dark' : 'light');
}

function toggleThemeMode() {
    const currentMode = document.documentElement.dataset.themeMode === 'dark' ? 'dark' : 'light';
    applyThemeMode(currentMode === 'dark' ? 'light' : 'dark');
}

function syncThemeModeButton() {
    const isDarkMode = document.documentElement.dataset.themeMode === 'dark';
    const themeButton = document.getElementById('sidebar-theme-btn');
    if (!themeButton) return;
    const icon = themeButton.querySelector('i');
    themeButton.classList.toggle('active', isDarkMode);
    themeButton.setAttribute('aria-pressed', String(isDarkMode));
    themeButton.title = isDarkMode ? '切換白天模式' : '切換黑夜模式';

    if (icon) {
        icon.classList.toggle('fa-moon', !isDarkMode);
        icon.classList.toggle('fa-sun', isDarkMode);
    }
}

function refreshThemeSensitiveViews() {
    const strategySection = document.getElementById('strategy');
    const schedule = document.getElementById('schedule');
    if (!strategySection || !strategySection.open || !schedule || schedule.style.display !== 'block') return;
    loadLotteryDashboard().catch((error) => {
        console.error('Failed to refresh strategy views after theme change:', error);
    });
}

// Pages that were merged: old ids still work (the list is in vbt/__init__.py).
const SECTION_ALIASES = window.APP_BOOTSTRAP?.sectionAliases || {};

const SECTION_ANCHORS = { 'court-status': 'schedule' };
function resolveSection(sectionId) {
    return SECTION_ALIASES[sectionId] || sectionId;
}

function onStrategyFoldToggle(details) {
    if (!details.open || !isCaptainRole()) return;
    ensureSectionDataLoaded('strategy').catch((error) => console.error('Failed to load lottery tools', error));
}

function openStrategyFold() {
    const fold = document.getElementById('strategy');
    if (!fold) return;
    fold.open = true;
    onStrategyFoldToggle(fold); // already open (opened by the address itself): no toggle event comes
    setTimeout(() => fold.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
}

function canAccessSection(sectionId, role) {
    sectionId = resolveSection(sectionId);
    const targetSection = document.getElementById(sectionId);
    if (!targetSection) return false;
    const access = targetSection.dataset.access || '';
    if (access === 'captain') return role === 'captain';
    if (access === 'member') return role === 'captain' || role === 'member';
    return true;
}

function getInitialSection(role) {
    const savedSection = resolveSection(sessionStorage.getItem(LAST_SECTION_KEY) || 'home');
    return canAccessSection(savedSection, role) ? savedSection : 'home';
}

function showSection(sectionId, options = {}) {
    let requested = sectionId;
    if (typeof closeNotifications === 'function') closeNotifications();
    sectionId = resolveSection(sectionId);
    if (requested === 'strategy' && isCaptainRole()) setTimeout(openStrategyFold, 0);
    if (requested === 'approval' && typeof settingsState !== 'undefined') { // 帳號 now lives in 設定
        settingsState.tab = 'members';
        sessionStorage.setItem('vbt_settings_tab', 'members');
    }
    const anchor = SECTION_ANCHORS[requested];
    if (requested === 'team-videos' || requested === 'team-docs') switchDataTab(requested);
    if (anchor && requested !== 'strategy' && !options.fromHistory) setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 250);
    if (!canAccessSection(sectionId, currentRole())) {
        if (!currentRole() && document.getElementById(sectionId)) {
            uiPendingPage = requested; // go there right after logging in
            openLogin();
        }
        sectionId = 'home';
        requested = 'home';
    }
    if (typeof vbOnSectionChange === 'function') vbOnSectionChange(sectionId);
    const sections = document.querySelectorAll('.content-section');
    sections.forEach(section => {
        section.style.display = 'none';
    });

    if (!options.fromHistory) uiRecordPage(requested, options);
    uiPageShown(requested);
    const targetSection = document.getElementById(sectionId);
    if (targetSection) {
        targetSection.style.display = 'block';
        if (!anchor || options.fromHistory) uiScroller()?.scrollTo(0, 0);
        sessionStorage.setItem(LAST_SECTION_KEY, sectionId);
    } else {
        console.error('Element with ID "' + sectionId + '" not found.');
        return; 
    }

    const menuItems = document.querySelectorAll('.menu-list li');
    menuItems.forEach(item => {
        item.classList.remove('active');
        item.removeAttribute('aria-current');
    });

    const activeItem = Array.from(menuItems).find(item => item.dataset.section === sectionId
        || (item.dataset.also || '').split(' ').includes(sectionId)
        || (item.getAttribute('onclick') || '').includes(`'${sectionId}'`));

    if (activeItem) {
        activeItem.classList.add('active');
        activeItem.setAttribute('aria-current', 'page');
    }

    const mainApp = document.getElementById('main-app');
    if (mainApp && !mainApp.classList.contains('sidebar-pinned')) {
        closeSidebar();
    }

    ensureSectionDataLoaded(sectionId).catch((error) => {
        console.error(`Failed to load section data for ${sectionId}`, error);
    });
}

function resetSectionLoadState() {
    Object.keys(sectionLoadState).forEach((key) => {
        delete sectionLoadState[key];
    });
}

async function ensureSectionDataLoaded(sectionId, options = {}) {
    const force = options.force === true;
    if (!force && sectionLoadState[sectionId]) return;

    if (sectionId === 'home') {
        await Promise.all([loadGallery(), initPracticeCalendar(), currentRole() ? loadMemberHome() : Promise.resolve()]);
    } else if (sectionId === 'schedule') {
        await loadCourtStatus();
    } else if (sectionId === 'strategy') {
        renderIndependentAccountPlanSection();
        await Promise.all([loadLotteryBids(), loadLotteryDashboard()]);
    } else if (sectionId === 'training-menu' && currentRole()) {
        await ensureTrainingMenu();
    } else if (sectionId === 'posts' && currentRole()) {
        await loadAllPosts(); // always fresh: new posts and comments since the last visit
        return;
    } else if (sectionId === 'team-data') {
        await Promise.all([loadTeamResources(), loadVideoSections()]);
    } else if (sectionId === 'matches' && currentRole()) {
        await initMatchTracker();
    } else if (sectionId === 'game' && currentRole()) {
        loadGamePage();
        return;
    } else if (sectionId === 'team' && currentRole()) {
        await loadTeamPage();
        return; // always fresh: profiles and who is online
    } else if (sectionId === 'profile' && currentRole()) {
        await loadProfilePage();
        return;
    } else if (sectionId === 'lineup' && currentRole()) {
        await loadLineupBoard();
    } else if (sectionId === 'settings' && currentRole() === 'captain') {
        await loadSettingsPage();
    }

    sectionLoadState[sectionId] = true;
}
