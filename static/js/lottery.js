const LOTTERY_WEEKDAY_KEY = 'vbt_lottery_weekdays';
const PROBABILITY_WEEKDAY_KEY = 'vbt_probability_weekdays';
const STRATEGY_WEEKDAY_KEY = 'vbt_strategy_weekdays';
const PROBABILITY_COURT_KEY = 'vbt_probability_courts';
const STRATEGY_COURT_KEY = 'vbt_strategy_courts';
const STRATEGY_INCLUDE_DATES_KEY = 'vbt_strategy_include_dates';
const STRATEGY_EXCLUDE_DATES_KEY = 'vbt_strategy_exclude_dates';
const PROBABILITY_START_MONTH_KEY = 'vbt_probability_start_month';
const PROBABILITY_END_MONTH_KEY = 'vbt_probability_end_month';
const STRATEGY_TICKET_BUDGET_KEY = 'vbt_strategy_ticket_budget';
const STRATEGY_WEIGHT_RATIO_KEY = 'vbt_strategy_weight_ratio';
const ACCOUNT_PLAN_STORAGE_PREFIX = 'vbt_account_plan_draft';
const ACCOUNT_PLAN_WEEKDAY_KEY = 'vbt_account_plan_weekdays';
const ACCOUNT_PLAN_MONTH_KEY = 'vbt_account_plan_month';
const LOTTERY_COURTS = configLotteryCourts();
const LOTTERY_WEEKDAY_NAMES = ['一', '二', '三', '四', '五', '六', '日'];
const LOTTERY_ACCOUNT_NAMES = configAccountLabels();
const ACCOUNT_CAPACITY = configTicketsPerAccount();
const POOL_CAP = configMaxTicketsPerPool();
const TICKET_OPTIONS = Array.from({ length: POOL_CAP + 1 }, (_, index) => index);
const lotteryBidsCache = {};
const lotteryEditState = {
    active: false,
    monthId: null,
    draftRows: []
};
let activeLotteryTab = 'current';
const SCOPE_TABS = {
    semester: { dataKey: 'semester', label: '本學期' },
    all: { dataKey: 'all_time', label: '長期' },
    selected: { dataKey: 'selected', label: '自訂區間' },
};
const SCOPE_TAB_KEYS = Object.keys(SCOPE_TABS);
let activeProbabilityTab = 'semester';
let activeStrategyTab = 'semester';
let lotterySelectedMonthId = getMonthData(0).id;
let lotteryDashboardAbortController = null;
let latestLotteryDashboardData = null;
const strategyPlanDrafts = {
    semester: null,
    selected: null,
    all: null,
};

function cloneJson(value) {
    return value ? JSON.parse(JSON.stringify(value)) : null;
}

function getStrategyDraftKey(tabKey = activeStrategyTab) {
    return SCOPE_TABS[tabKey] ? tabKey : 'semester';
}

function scopeData(tabKey) {
    return latestLotteryDashboardData?.[SCOPE_TABS[getStrategyDraftKey(tabKey)].dataKey] || null;
}

function scopeSummaryLabel(tabKey) {
    const key = getStrategyDraftKey(tabKey);
    const bundle = scopeData(key) || {};
    const target = latestLotteryDashboardData?.strategy?.target_month || getMonthData(1).id;
    const months = (bundle.months_used || []).map((m) => m.replace('-', '/')).join('、') || '無';
    const prefix = key === 'semester' ? `本學期（${bundle.term_label || ''}）` : (key === 'all' ? '長期歷史' : '自訂區間');
    return `要投 ${Number(target.slice(5))} 月・參考${prefix} ${months}`;
}

function createStrategyPoolKey(pool) {
    return String(pool?.pool_id || `${pool?.date || ''}|${pool?.time || ''}|${pool?.court || ''}`);
}

function getPoolPredictiveWinProbability(pool, tickets) {
    const normalizedTickets = Math.max(0, Math.min(POOL_CAP, Number.parseInt(tickets, 10) || 0));
    if (normalizedTickets <= 0) return 0;
    const predictiveMap = pool?.predictive_win_probability_by_tickets || {};
    return Number(predictiveMap[String(normalizedTickets)] || 0);
}

function initializeStrategyPlanDrafts() {
    SCOPE_TAB_KEYS.forEach((tab) => {
        strategyPlanDrafts[tab] = cloneJson(latestLotteryDashboardData?.strategy?.[SCOPE_TABS[tab].dataKey]);
    });
    for (const tab of SCOPE_TAB_KEYS) {
        const plan = getStrategyPlanDraft(tab);
        if (!plan) continue;
        try {
            const saved = JSON.parse(localStorage.getItem(getStrategyDistributionKey(tab)) || 'null');
            if (!saved || typeof saved !== 'object') continue;
            for (const pool of plan.candidate_pools || []) {
                const tickets = saved[createStrategyPoolKey(pool)];
                if (!Number.isInteger(tickets) || tickets < 0 || tickets > POOL_CAP) continue;
                pool.recommended_tickets = tickets;
                pool.recommended_win_probability = Math.round(getPoolPredictiveWinProbability(pool, tickets) * 10) / 10;
            }
        } catch (error) {
            console.warn('無法讀取已儲存的策略分布', error);
        }
    }
}

function getStrategyDistributionKey(tabKey = activeStrategyTab) {
    const tab = getStrategyDraftKey(tabKey);
    const plan = getStrategyPlanDraft(tab);
    const context = [latestLotteryDashboardData?.strategy?.target_month, tab,
        plan?.available_tickets, (plan?.candidate_pools || []).map(createStrategyPoolKey).sort()];
    return `vbt_strategy_distribution:${JSON.stringify(context)}`;
}

function saveStrategyDistribution() {
    const plan = getStrategyPlanDraft();
    if (!plan?.candidate_pools?.length) return showToast('目前沒有可儲存的策略分布。', 'error');
    const summary = getStrategyManualAllocationSummary(plan.candidate_pools);
    if (summary.isOverBudget) return showToast('分配張數超過可用投籤數，請先調整。', 'error');
    try {
        localStorage.setItem(getStrategyDistributionKey(), JSON.stringify(Object.fromEntries(
            plan.candidate_pools.map((pool) => [createStrategyPoolKey(pool), pool.recommended_tickets || 0])
        )));
        showToast('已儲存分布至此瀏覽器，相同月份與篩選條件會自動還原。', 'success');
    } catch (error) {
        showToast('儲存失敗，請確認瀏覽器允許儲存資料。', 'error');
    }
}

// '2027-01' -> '2027 年 1 月', or just '12 月' this year
function lotteryMonthName(monthId) {
    const [year, month] = String(monthId).split('-').map(Number);
    return `${year === new Date().getFullYear() ? '' : `${year} 年 `}${month} 月`;
}

async function importAccountPlanToLottery() {
    const monthId = getSelectedAccountPlanMonth();
    const rows = getStoredAccountPlanRows(monthId);
    const assignments = getAccountAssignmentPlan(monthId, rows);
    if (assignments.unassigned.length) return showToast('還有籤沒分到帳號，先到「分到帳號」調整好再帶入', 'error');
    if (!assignments.accounts.some((account) => account.ticketsUsed > 0)) {
        return showToast(`${lotteryMonthName(monthId)}還沒有分配，先做完「分到帳號」再帶入`, 'error');
    }
    if (lotteryEditState.active && !(await uiConfirm('用分配結果取代目前的編輯？還沒儲存的內容會不見。', { ok: '取代' }))) return;
    const tab = { [getMonthData(0).id]: 'current', [getMonthData(1).id]: 'next' }[monthId] || 'selected';
    if (tab === 'selected') {
        lotterySelectedMonthId = monthId;
        const picker = document.getElementById('lottery-month-picker');
        if (picker) picker.value = monthId;
    }
    lotteryEditState.active = true;
    lotteryEditState.monthId = monthId;
    lotteryEditState.draftRows = cloneLotteryRows(rows);
    updateLotteryMonthLabels();
    switchLotteryTab(tab);
    refreshLotteryTableByMonth(monthId);
    updateLotteryEditButton();
    showToast(`已帶入 ${lotteryMonthName(monthId)}的分配，看過沒問題就按「儲存」`, 'success');
}

function getStrategyPlanDraft(tabKey = activeStrategyTab) {
    return strategyPlanDrafts[getStrategyDraftKey(tabKey)];
}

function renderStrategyPanelByTab(tabKey = activeStrategyTab) {
    const normalizedTabKey = getStrategyDraftKey(tabKey);
    const panel = document.getElementById(`strategy-${normalizedTabKey}-panel`);
    if (!panel) return;
    panel.innerHTML = renderStrategyTable(getStrategyPlanDraft(normalizedTabKey), scopeSummaryLabel(normalizedTabKey), normalizedTabKey);
}

function updateStrategyRecommendedTickets(tabKey, poolKey, value) {
    const plan = getStrategyPlanDraft(tabKey);
    if (!plan || !Array.isArray(plan.candidate_pools)) return;
    const pool = plan.candidate_pools.find((item) => createStrategyPoolKey(item) === String(poolKey));
    if (!pool) return;

    const nextTickets = Math.max(0, Math.min(POOL_CAP, Number.parseInt(value, 10) || 0));
    pool.recommended_tickets = nextTickets;
    pool.recommended_win_probability = Math.round(getPoolPredictiveWinProbability(pool, nextTickets) * 10) / 10;

    renderStrategyPanelByTab(tabKey);
}

function initCheckboxFilter(selector, storageKey, defaultValues, valueGetter, onChange) {
    const checkboxes = document.querySelectorAll(selector);
    if (checkboxes.length === 0) return;

    let selectedValues = defaultValues;
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
        if (Array.isArray(saved) && saved.length > 0) {
            selectedValues = saved;
        }
    } catch (error) {
        console.warn(`Failed to parse ${storageKey}`, error);
    }

    checkboxes.forEach((checkbox) => {
        const value = valueGetter(checkbox);
        checkbox.checked = selectedValues.includes(value);
        checkbox.addEventListener('change', () => {
            const selected = Array.from(checkboxes)
                .filter((item) => item.checked)
                .map((item) => valueGetter(item));

            if (selected.length === 0) {
                checkbox.checked = true;
                return;
            }

            localStorage.setItem(storageKey, JSON.stringify(selected));
            onChange();
        });
    });
}

function getStoredCheckboxValues(selector, storageKey, defaultValues, valueGetter) {
    const checkboxes = document.querySelectorAll(selector);
    if (checkboxes.length > 0) {
        const selected = Array.from(checkboxes)
            .filter((checkbox) => checkbox.checked)
            .map((checkbox) => valueGetter(checkbox));
        return selected.length > 0 ? selected : defaultValues;
    }

    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
        if (Array.isArray(saved) && saved.length > 0) {
            return saved;
        }
    } catch (error) {
        console.warn(`Failed to read ${storageKey}`, error);
    }

    return defaultValues;
}

function getDefaultLotteryWeekdays() {
    return [0, 4];
}

function getDefaultStrategyWeekdays() {
    return [0, 4];
}

function getSelectedLotteryWeekdays() {
    return getStoredCheckboxValues('[data-lottery-weekday]', LOTTERY_WEEKDAY_KEY, getDefaultLotteryWeekdays(), (checkbox) => Number(checkbox.dataset.lotteryWeekday));
}

function getSelectedProbabilityWeekdays() {
    return getStoredCheckboxValues('[data-probability-weekday]', PROBABILITY_WEEKDAY_KEY, getDefaultLotteryWeekdays(), (checkbox) => Number(checkbox.dataset.probabilityWeekday));
}

function getSelectedStrategyWeekdays() {
    return getStoredCheckboxValues('[data-strategy-weekday]', STRATEGY_WEEKDAY_KEY, getDefaultStrategyWeekdays(), (checkbox) => Number(checkbox.dataset.strategyWeekday));
}

function getSelectedProbabilityCourts() {
    return getStoredCheckboxValues('[data-probability-court]', PROBABILITY_COURT_KEY, LOTTERY_COURTS, (checkbox) => checkbox.dataset.probabilityCourt);
}

function getSelectedStrategyCourts() {
    return getStoredCheckboxValues('[data-strategy-court]', STRATEGY_COURT_KEY, LOTTERY_COURTS, (checkbox) => checkbox.dataset.strategyCourt);
}

function getSelectedAccountPlanWeekdays() {
    return getStoredCheckboxValues('[data-account-plan-weekday]', ACCOUNT_PLAN_WEEKDAY_KEY, getDefaultLotteryWeekdays(), (checkbox) => Number(checkbox.dataset.accountPlanWeekday));
}

function getSelectedAccountPlanMonth() {
    const savedMonth = normalizeMonthString(localStorage.getItem(ACCOUNT_PLAN_MONTH_KEY) || '');
    return savedMonth || getMonthData(1).id;
}

function setSelectedAccountPlanMonth(monthId) {
    const normalized = normalizeMonthString(monthId);
    if (!normalized) return;
    localStorage.setItem(ACCOUNT_PLAN_MONTH_KEY, normalized);
}

function readStoredDateList(storageKey) {
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
        if (!Array.isArray(saved)) return [];
        return saved
            .map((value) => normalizeCourtDateValue(value))
            .filter(Boolean)
            .filter((value, index, array) => array.indexOf(value) === index)
            .sort();
    } catch (error) {
        console.warn(`Failed to read ${storageKey}`, error);
        return [];
    }
}

function getStrategyIncludedDates() {
    return readStoredDateList(STRATEGY_INCLUDE_DATES_KEY);
}

function getStrategyExcludedDates() {
    return readStoredDateList(STRATEGY_EXCLUDE_DATES_KEY);
}

function saveStrategyDateList(storageKey, values) {
    localStorage.setItem(storageKey, JSON.stringify(values));
}

function renderStrategyDateTags(containerId, values, mode) {
    const container = document.getElementById(containerId);
    if (!container) return;
    if (!Array.isArray(values) || values.length === 0) {
        container.innerHTML = '';
        return;
    }

    container.innerHTML = values.map((dateValue) => `
        <span class="strategy-date-tag${mode === 'exclude' ? ' strategy-date-tag--exclude' : ''}">
            <span>${mode === 'exclude' ? '不投' : '加投'} ${shortDateLabel(dateValue)}</span>
            <button type="button" aria-label="取消" onclick="removeStrategyDate('${mode}', '${dateValue}')">&times;</button>
        </span>
    `).join('');
}

function renderStrategyDateFilters() {
    renderStrategyDateTags('strategy-include-dates', getStrategyIncludedDates(), 'include');
    renderStrategyDateTags('strategy-exclude-dates', getStrategyExcludedDates(), 'exclude');
}

function addStrategyDate(mode) {
    const picker = document.getElementById('strategy-date-picker');
    const normalizedDate = normalizeCourtDateValue(picker ? picker.value : '');
    if (!normalizedDate) {
        showToast('請先選擇日期。', 'error');
        return;
    }

    const targetKey = mode === 'exclude' ? STRATEGY_EXCLUDE_DATES_KEY : STRATEGY_INCLUDE_DATES_KEY;
    const otherKey = mode === 'exclude' ? STRATEGY_INCLUDE_DATES_KEY : STRATEGY_EXCLUDE_DATES_KEY;
    const nextValues = Array.from(new Set([...readStoredDateList(targetKey), normalizedDate])).sort();
    const nextOtherValues = readStoredDateList(otherKey).filter((value) => value !== normalizedDate);

    saveStrategyDateList(targetKey, nextValues);
    saveStrategyDateList(otherKey, nextOtherValues);
    renderStrategyDateFilters();
    loadLotteryDashboard();
}

function removeStrategyDate(mode, dateValue) {
    const storageKey = mode === 'exclude' ? STRATEGY_EXCLUDE_DATES_KEY : STRATEGY_INCLUDE_DATES_KEY;
    const nextValues = readStoredDateList(storageKey).filter((value) => value !== dateValue);
    saveStrategyDateList(storageKey, nextValues);
    renderStrategyDateFilters();
    loadLotteryDashboard();
}

function lotteryWeekdayIndex(dateValue) {
    const jsDay = new Date(`${dateValue}T00:00:00`).getDay();
    return (jsDay + 6) % 7;
}

function initLotteryWeekdayFilters() {
    initCheckboxFilter('[data-lottery-weekday]', LOTTERY_WEEKDAY_KEY, getDefaultLotteryWeekdays(), (checkbox) => Number(checkbox.dataset.lotteryWeekday), () => {
        loadLotteryBids();
        loadLotteryDashboard();
    });
    initCheckboxFilter('[data-probability-weekday]', PROBABILITY_WEEKDAY_KEY, getDefaultLotteryWeekdays(), (checkbox) => Number(checkbox.dataset.probabilityWeekday), loadLotteryDashboard);
    initCheckboxFilter('[data-strategy-weekday]', STRATEGY_WEEKDAY_KEY, getDefaultStrategyWeekdays(), (checkbox) => Number(checkbox.dataset.strategyWeekday), loadLotteryDashboard);
    initCheckboxFilter('[data-probability-court]', PROBABILITY_COURT_KEY, LOTTERY_COURTS, (checkbox) => checkbox.dataset.probabilityCourt, loadLotteryDashboard);
    initCheckboxFilter('[data-strategy-court]', STRATEGY_COURT_KEY, LOTTERY_COURTS, (checkbox) => checkbox.dataset.strategyCourt, loadLotteryDashboard);
    renderStrategyDateFilters();
}

function normalizeLotterySlot(slotData) {
    const normalized = {};
    LOTTERY_COURTS.forEach((court) => {
        const rawValue = slotData && Object.prototype.hasOwnProperty.call(slotData, court) ? slotData[court] : 0;
        normalized[court] = Math.max(0, Math.min(POOL_CAP, Number.parseInt(rawValue, 10) || 0));
    });
    return normalized;
}

function normalizeLotteryRow(row) {
    const normalizedDate = normalizeCourtDateValue(row.date);
    
    const dateObj = new Date(normalizedDate);
    const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
    const weekdayStr = weekdays[dateObj.getDay()];

    return {
        date: normalizedDate,
        weekday: weekdayStr,
        ...Object.fromEntries(configSlotKeys().map((key) => [key, normalizeLotterySlot(row[key] || {})])),
    };
}

function cloneLotteryRows(rows) {
    return JSON.parse(JSON.stringify(Array.isArray(rows) ? rows : []));
}

function getAccountPlanStorageKey(monthId) {
    return `${ACCOUNT_PLAN_STORAGE_PREFIX}:${monthId}`;
}

function buildZeroLotteryRows(monthId) {
    const [year, month] = monthId.split('-').map(Number);
    const lastDay = new Date(year, month, 0).getDate();
    const rows = [];
    for (let day = 1; day <= lastDay; day++) {
        const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        rows.push({
            date: dateKey,
            weekday: LOTTERY_WEEKDAY_NAMES[lotteryWeekdayIndex(dateKey)],
            ...Object.fromEntries(configSlotKeys().map((key) => [key, normalizeLotterySlot({})])),
        });
    }
    return rows;
}

function getStoredAccountPlanRows(monthId) {
    const storageKey = getAccountPlanStorageKey(monthId);
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
        if (!Array.isArray(saved) || saved.length === 0) return buildZeroLotteryRows(monthId);
        const normalizedMap = new Map(saved.map((row) => {
            const normalized = normalizeLotteryRow(row);
            return [normalized.date, normalized];
        }));
        return buildZeroLotteryRows(monthId).map((row) => normalizedMap.get(row.date) || row);
    } catch (error) {
        console.warn(`Failed to read account plan rows for ${monthId}`, error);
        return buildZeroLotteryRows(monthId);
    }
}

function saveAccountPlanRows(monthId, rows) {
    const storageKey = getAccountPlanStorageKey(monthId);
    localStorage.setItem(storageKey, JSON.stringify(rows.map(normalizeLotteryRow)));
    localStorage.removeItem(accountAssignmentStorageKey(monthId));
}

function updateAccountPlanCell(monthId, rowDate, slotKey, court, value) {
    const rows = getStoredAccountPlanRows(monthId);
    const normalizedDate = normalizeCourtDateValue(rowDate);
    const row = rows.find((item) => item.date === normalizedDate);
    if (!row) return;
    row[slotKey] = normalizeLotterySlot(row[slotKey] || {});
    row[slotKey][court] = Math.max(0, Math.min(POOL_CAP, Number.parseInt(value, 10) || 0));
    saveAccountPlanRows(monthId, rows);
    renderIndependentAccountPlanSection();
}

function resetAccountAssignments(monthId) {
    localStorage.removeItem(accountAssignmentStorageKey(monthId));
    renderIndependentAccountPlanSection();
    showToast('已重新自動分配', 'success');
}

async function clearAccountPlanRows(monthId) {
    if (!(await uiConfirm(`清空 ${Number(monthId.slice(5))} 月的帳號分配？所有張數都會歸零。`, { ok: '清空', danger: true }))) return;
    saveAccountPlanRows(monthId, buildZeroLotteryRows(monthId));
    renderIndependentAccountPlanSection();
}

function countPlanTickets(rows) {
    return rows.map(normalizeLotteryRow).reduce((sum, row) => sum + configSlotKeys().reduce((slotSum, key) => slotSum
        + LOTTERY_COURTS.reduce((acc, court) => acc + (row[key]?.[court] || 0), 0), 0), 0);
}

// ---- 算策略 → 分到帳號 → 送出 → 紀錄: one step on screen at a time ----
function switchLotteryStep(step) {
    document.querySelectorAll('#lottery-steps [data-step]').forEach((button) => {
        const on = button.dataset.step === step;
        button.classList.toggle('is-active', on);
        button.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('#strategy [data-step-panel]').forEach((panel) => { panel.hidden = panel.dataset.stepPanel !== step; });
    sessionStorage.setItem('vbt_lottery_step', step);
    if (step === 'submit') loadSubmissionHelper(getSelectedAccountPlanMonth());
}

function goLotteryStep(step) {
    switchLotteryStep(step);
    document.getElementById('lottery-steps')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

async function useStrategyForAccounts() {
    if (await importStrategyToAccountPlan()) goLotteryStep('accounts');
}

function buildRowsFromStrategyPlan(strategyPlan, monthId) {
    const rows = buildZeroLotteryRows(monthId);
    const rowMap = new Map(rows.map((row) => [row.date, row]));
    (strategyPlan?.candidate_pools || []).forEach((pool) => {
        const row = rowMap.get(pool.date);
        if (!row) return;
        const slotKey = pool.slot || slotKeyForTime(pool.time);
        if (!slotKey || !row[slotKey]) return;
        row[slotKey][pool.court] = Math.max(0, Math.min(POOL_CAP, Number.parseInt(pool.recommended_tickets || 0, 10) || 0));
    });
    return rows;
}

async function importStrategyToAccountPlan() {
    const monthId = latestLotteryDashboardData?.strategy?.target_month || getMonthData(1).id;
    const strategyPlan = getStrategyPlanDraft(activeStrategyTab);
    if (!strategyPlan || !Array.isArray(strategyPlan.candidate_pools)) {
        showToast('還沒有算出策略，請稍等或調整條件。', 'error');
        return false;
    }
    const next = buildRowsFromStrategyPlan(strategyPlan, monthId).map(normalizeLotteryRow);
    const current = getStoredAccountPlanRows(monthId).map(normalizeLotteryRow);
    setSelectedAccountPlanMonth(monthId);
    if (JSON.stringify(next) !== JSON.stringify(current)) {
        if (countPlanTickets(current) && !(await uiConfirm(`用新的策略取代 ${Number(monthId.slice(5))} 月的帳號分配？之前手動調整的會不見。`, { ok: '取代' }))) {
            renderIndependentAccountPlanSection();
            return true; // keep the old one, but still go on
        }
        saveAccountPlanRows(monthId, next);
    }
    renderIndependentAccountPlanSection();
    return true;
}

function slotOrderIndex(time) {
    return Math.max(0, slotIndexOf(time));
}

// The accounts with room all hold this pool already: a full account that doesn't hold it takes it and
// passes one of its own tickets to one of them. While there is room, such a swap always exists.
function swapInTicket(bins, request, poolKey) {
    const holds = (bin, item) => bin.some((other) => poolKey(other) === poolKey(item));
    const roomy = bins.filter((bin) => bin.length < ACCOUNT_CAPACITY);
    for (const full of bins.filter((bin) => bin.length >= ACCOUNT_CAPACITY && !holds(bin, request))) {
        for (const target of roomy) {
            const movable = full.filter((item) => !holds(target, item));
            const index = full.indexOf(movable.find((item) => target.some((other) => other.court === item.court)) || movable[0]);
            if (index < 0) continue;
            target.push(full[index]);
            full[index] = request;
            return true;
        }
    }
    return false;
}

function buildAccountAssignmentsFromRows(rows) {
    const accountState = LOTTERY_ACCOUNT_NAMES.map((account) => ({
        account,
        ticketsUsed: 0,
        assignments: [],
        slotCounts: {},
        courtCounts: {},
    }));
    const requests = [];
    (rows || []).forEach((row) => {
        const normalized = normalizeLotteryRow(row);
        configSlots().map((slot) => [slot.key, slot.label]).forEach(([slotKey, timeLabel]) => {
            LOTTERY_COURTS.forEach((court) => {
                const tickets = normalized[slotKey]?.[court] || 0;
                if (tickets > 0) {
                    requests.push({
                        date: normalized.date,
                        weekday: normalized.weekday,
                        time: timeLabel,
                        court,
                        tickets,
                    });
                }
            });
        });
    });

    // Hand-submission friendly packing:
    //  1. Each court is split into "lanes": lane k holds the k-th ticket of every pool of that court,
    //     so a lane never repeats a pool (copies of one pool must go to different accounts).
    //  2. Walking the lanes date by date, each court is cut into account-sized pieces
    //     (one court, consecutive dates, 前半/後半 of a day together, no repeated pool).
    //  3. Pieces are placed largest first: into an empty account while one is left, otherwise into the
    //     account whose free room fits best; only a piece that fits nowhere is split ticket by ticket.
    //  4. Accounts are finally ordered by court and date, so A holds the first court.
    const byDateTime = (a, b) => a.date.localeCompare(b.date) || slotOrderIndex(a.time) - slotOrderIndex(b.time);
    const poolKey = (item) => `${item.date}|${item.time}|${item.court}`;
    const pieces = [];
    LOTTERY_COURTS.forEach((court) => {
        const courtRequests = requests.filter((request) => request.court === court).sort(byDateTime);
        const lanes = Math.max(0, ...courtRequests.map((request) => request.tickets));
        let pending = [];
        for (let lane = 0; lane < lanes; lane += 1) {
            courtRequests.filter((request) => request.tickets > lane).forEach((request) => pending.push(request));
        }
        while (pending.length) {
            const piece = [];
            const used = new Set();
            const rest = [];
            pending.forEach((request) => {
                if (piece.length < ACCOUNT_CAPACITY && !used.has(poolKey(request))) {
                    piece.push(request);
                    used.add(poolKey(request));
                } else {
                    rest.push(request);
                }
            });
            pieces.push(piece);
            pending = rest;
        }
    });
    pieces.sort((a, b) => b.length - a.length);

    const bins = accountState.map(() => []);
    const room = (bin) => ACCOUNT_CAPACITY - bin.length;
    const fitsWhole = (bin, piece) => room(bin) >= piece.length
        && !piece.some((request) => bin.some((item) => poolKey(item) === poolKey(request)));
    const unassignedCounts = new Map();
    pieces.forEach((piece) => {
        const empty = bins.find((bin) => bin.length === 0);
        const best = empty || bins
            .filter((bin) => fitsWhole(bin, piece))
            .sort((a, b) => room(a) - room(b))[0];
        if (best) {
            best.push(...piece);
            return;
        }
        piece.forEach((request) => {
            const target = bins
                .filter((bin) => room(bin) > 0 && !bin.some((item) => poolKey(item) === poolKey(request)))
                .sort((a, b) => Number(b.some((item) => item.court === request.court)) - Number(a.some((item) => item.court === request.court))
                    || room(b) - room(a))[0];
            if (target) target.push(request);
            else if (!swapInTicket(bins, request, poolKey)) unassignedCounts.set(request, (unassignedCounts.get(request) || 0) + 1);
        });
    });

    const binOrder = (bin) => {
        const first = [...bin].sort((a, b) => LOTTERY_COURTS.indexOf(a.court) - LOTTERY_COURTS.indexOf(b.court) || byDateTime(a, b))[0];
        return first ? [LOTTERY_COURTS.indexOf(first.court), first.date, slotOrderIndex(first.time)] : [Infinity, '', 0];
    };
    bins.sort((a, b) => {
        const [ca, da, ta] = binOrder(a);
        const [cb, db, tb] = binOrder(b);
        return ca - cb || da.localeCompare(db) || ta - tb;
    });
    bins.forEach((bin, index) => {
        const account = accountState[index];
        bin.forEach((request) => {
            account.ticketsUsed += 1;
            const slotKey = `${request.date}|${request.time}`;
            account.slotCounts[slotKey] = (account.slotCounts[slotKey] || 0) + 1;
            account.courtCounts[request.court] = (account.courtCounts[request.court] || 0) + 1;
            account.assignments.push({ date: request.date, weekday: request.weekday, time: request.time, court: request.court });
        });
    });
    const unassigned = [...unassignedCounts.entries()].map(([request, count]) => ({ ...request, unassignedCount: count }));

    accountState.forEach((account) => {
        account.assignments.sort((a, b) => LOTTERY_COURTS.indexOf(a.court) - LOTTERY_COURTS.indexOf(b.court) || byDateTime(a, b));
    });

    return { accounts: accountState, unassigned };
}

function accountAssignmentStorageKey(monthId) {
    return `vbt_account_assignments:${monthId}`;
}

function accountRowsSignature(rows) {
    return JSON.stringify(rows.map(normalizeLotteryRow).sort((a, b) => a.date.localeCompare(b.date)));
}

function getAccountAssignmentPlan(monthId, rows) {
    const automatic = buildAccountAssignmentsFromRows(rows);
    try {
        const saved = JSON.parse(localStorage.getItem(accountAssignmentStorageKey(monthId)) || 'null');
        if (saved?.signature !== accountRowsSignature(rows)) return automatic;
        const accounts = LOTTERY_ACCOUNT_NAMES.map((account) => {
            const assignments = saved.accounts[account];
            if (!Array.isArray(assignments) || assignments.length > ACCOUNT_CAPACITY
                || new Set(assignments.map(createStrategyPoolKey)).size !== assignments.length) throw new Error('Invalid assignments');
            return { account, assignments, ticketsUsed: assignments.length };
        });
        const keys = (list) => list.flatMap((account) => account.assignments.map(createStrategyPoolKey)).sort().join('\n');
        if (keys(accounts) !== keys(automatic.accounts)) return automatic;
        return { accounts, unassigned: automatic.unassigned };
    } catch (error) {
        return automatic;
    }
}

function moveAccountTicket(monthId, sourceName, sourceIndex, targetName, targetIndex = null) {
    const rows = getStoredAccountPlanRows(monthId);
    const plan = getAccountAssignmentPlan(monthId, rows);
    const source = plan.accounts.find((account) => account.account === sourceName);
    const target = plan.accounts.find((account) => account.account === targetName);
    if (!source || !target || !Number.isInteger(sourceIndex)) return false;
    const ticket = source.assignments[sourceIndex];
    if (!ticket) return false;
    const swap = targetIndex !== null;
    const other = swap && Number.isInteger(targetIndex) ? target.assignments[targetIndex] : null;
    if (swap && !other) return false;
    if (source === target) {
        const destination = swap ? targetIndex : source.assignments.length - 1;
        if (sourceIndex === destination) return false;
        source.assignments.splice(sourceIndex, 1);
        source.assignments.splice(destination, 0, ticket);
    } else {
        if (!swap && target.assignments.length >= ACCOUNT_CAPACITY) {
            showToast(`此帳號已滿 ${ACCOUNT_CAPACITY} 張，請拖到其中一張籤上交換。`, 'error');
            return false;
        }
        const duplicate = (items, item, excluded) => items.some((entry, index) => index !== excluded && createStrategyPoolKey(entry) === createStrategyPoolKey(item));
        if (duplicate(target.assignments, ticket, swap ? targetIndex : -1)
            || (swap && duplicate(source.assignments, other, sourceIndex))) {
            showToast('同一帳號不能重複投同日期、時段及場地。', 'error');
            return false;
        }
        if (swap) {
            source.assignments[sourceIndex] = other;
            target.assignments[targetIndex] = ticket;
        } else {
            source.assignments.splice(sourceIndex, 1);
            target.assignments.push(ticket);
        }
    }
    try {
        localStorage.setItem(accountAssignmentStorageKey(monthId), JSON.stringify({
            signature: accountRowsSignature(rows),
            accounts: Object.fromEntries(plan.accounts.map((account) => [account.account, account.assignments])),
        }));
    } catch (error) {
        showToast('儲存失敗，請確認瀏覽器允許儲存資料。', 'error');
        return false;
    }
    renderIndependentAccountPlanSection();
    return true;
}

function bindAccountAssignmentDrag(container, monthId) {
    let picked = null;
    const clear = () => {
        picked = null;
        container.querySelectorAll('.is-ticket-selected, .is-ticket-target').forEach((node) => node.classList.remove('is-ticket-selected', 'is-ticket-target'));
    };
    const pick = (card) => {
        clear();
        picked = { account: card.dataset.account, index: Number(card.dataset.ticketIndex) };
        card.classList.add('is-ticket-selected');
    };
    const drop = (zone, card) => {
        if (!picked) return;
        moveAccountTicket(monthId, picked.account, picked.index, zone.dataset.dropAccount,
            card ? Number(card.dataset.ticketIndex) : null);
        clear();
    };
    container.querySelectorAll('[data-ticket-index]').forEach((card) => {
        card.addEventListener('dragstart', (event) => {
            pick(card);
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', card.getAttribute('aria-label'));
        });
        card.addEventListener('dragend', clear);
    });
    container.querySelectorAll('[data-drop-account]').forEach((zone) => {
        zone.tabIndex = 0;
        zone.setAttribute('aria-label', `帳號 ${zone.dataset.dropAccount}：放入選取的籤`);
        zone.addEventListener('dragover', (event) => {
            if (!picked) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            container.querySelectorAll('.is-ticket-target').forEach((node) => node.classList.remove('is-ticket-target'));
            (event.target.closest('[data-ticket-index]') || zone).classList.add('is-ticket-target');
        });
        zone.addEventListener('dragleave', (event) => {
            if (!zone.contains(event.relatedTarget)) zone.querySelectorAll('.is-ticket-target').forEach((node) => node.classList.remove('is-ticket-target'));
            zone.classList.remove('is-ticket-target');
        });
        zone.addEventListener('drop', (event) => {
            if (!picked) return;
            event.preventDefault();
            drop(zone, event.target.closest('[data-ticket-index]'));
        });
        const activate = (event) => {
            const card = event.target.closest('[data-ticket-index]');
            if (picked) drop(zone, card);
            else if (card) pick(card);
        };
        zone.addEventListener('click', activate);
        zone.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') clear();
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                activate(event);
            }
        });
    });
}

function toggleAccountPlanWeekday(value) {
    const weekdayValue = Number.parseInt(value, 10);
    if (!Number.isFinite(weekdayValue)) return;
    const current = new Set(getSelectedAccountPlanWeekdays());
    if (current.has(weekdayValue)) {
        if (current.size === 1) return;
        current.delete(weekdayValue);
    } else {
        current.add(weekdayValue);
    }
    localStorage.setItem(ACCOUNT_PLAN_WEEKDAY_KEY, JSON.stringify(Array.from(current).sort((a, b) => a - b)));
    renderIndependentAccountPlanSection();
}

function updateAccountPlanMonth(value) {
    const normalized = normalizeMonthString(value);
    if (!normalized) return;
    setSelectedAccountPlanMonth(normalized);
    renderIndependentAccountPlanSection();
}

function formatLotteryDateLabel(dateValue) {
    return `${dateValue} (${LOTTERY_WEEKDAY_NAMES[lotteryWeekdayIndex(dateValue)]})`;
}

function buildLotteryCalendarRowsWithWeekdays(monthId, data, weekdays) {
    const selectedWeekdays = new Set(weekdays);
    const [year, month] = monthId.split('-').map(Number);
    const lastDay = new Date(year, month, 0).getDate();
    const dataMap = new Map();

    (Array.isArray(data) ? data : []).forEach((row) => {
        const normalizedDate = normalizeCourtDateValue(row.date);
        if (!normalizedDate) return;
        dataMap.set(normalizedDate, normalizeLotteryRow(row));
    });

    const rows = [];
    for (let day = 1; day <= lastDay; day++) {
        const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        if (!selectedWeekdays.has(lotteryWeekdayIndex(dateKey))) continue;
        const existingRow = dataMap.get(dateKey);
        rows.push({
            date: formatLotteryDateLabel(dateKey),
            ...Object.fromEntries(configSlotKeys().map((key) => [key, existingRow ? existingRow[key] : normalizeLotterySlot({})])),
        });
    }
    return rows;
}

function buildAccountPlanRowsWithWeekdays(monthId, rows, weekdays) {
    return buildLotteryCalendarRowsWithWeekdays(monthId, rows, weekdays);
}

function setLotteryCache(monthId, rows) {
    const normalizedRows = rows.map(normalizeLotteryRow);
    lotteryBidsCache[monthId] = {
        allRows: normalizedRows,
        visibleRows: buildLotteryCalendarRowsWithWeekdays(monthId, normalizedRows, getSelectedLotteryWeekdays())
    };
}

function getLotteryRowsForMonth(monthId, visibleOnly = true) {
    const cache = lotteryBidsCache[monthId];
    if (!cache) return [];
    return visibleOnly ? cache.visibleRows : cache.allRows;
}

function getLotteryDraftRows(monthId, visibleOnly = true) {
    const sourceRows = lotteryEditState.active && lotteryEditState.monthId === monthId
        ? lotteryEditState.draftRows
        : getLotteryRowsForMonth(monthId, false);
    if (!visibleOnly) return sourceRows;

    const selectedWeekdays = new Set(getSelectedLotteryWeekdays());
    return sourceRows.filter((row) => {
        const dateValue = normalizeCourtDateValue(row.date);
        return dateValue ? selectedWeekdays.has(lotteryWeekdayIndex(dateValue)) : true;
    });
}

function getActiveLotteryMonthId() {
    if (activeLotteryTab === 'next') return getMonthData(1).id;
    if (activeLotteryTab === 'selected') return lotterySelectedMonthId;
    return getMonthData(0).id;
}

function updateLotteryMonthLabels() {
    const current = getMonthData(0);
    const next = getMonthData(1);
    const selected = getCourtMonthDataById(lotterySelectedMonthId);

    const labelCur = document.getElementById('label-lottery-current-month');
    const labelNext = document.getElementById('label-lottery-next-month');
    const labelSelected = document.getElementById('label-lottery-selected-month');
    if (labelCur) labelCur.innerText = `${current.displayNumber} 月`;
    if (labelNext) labelNext.innerText = `${next.displayNumber} 月`;
    if (labelSelected) {
        labelSelected.innerText = selected.id.replace('-', '/');
        // "other month" only when it is another month
        labelSelected.parentElement.hidden = [current.id, next.id].includes(selected.id) && activeLotteryTab !== 'selected';
    }
}

function updateLotteryEditButton() {
    const editBtn = document.getElementById('lottery-edit-btn');
    if (!editBtn) return;
    editBtn.hidden = activeLotteryTab === 'saved'; // pick a month first; one month is edited at a time
    const isEditing = lotteryEditState.active && lotteryEditState.monthId === getActiveLotteryMonthId();
    editBtn.innerHTML = isEditing
        ? '<i class="fas fa-times"></i> 取消編輯'
        : '<i class="fas fa-pen"></i> 編輯';
}

function refreshLotteryTableByMonth(monthId) {
    const currentMonthId = getMonthData(0).id;
    const nextMonthId = getMonthData(1).id;
    if (monthId === currentMonthId) renderLotteryTable(currentMonthId, 'lottery-display-current');
    if (monthId === nextMonthId) renderLotteryTable(nextMonthId, 'lottery-display-next');
    if (monthId === lotterySelectedMonthId) renderLotteryTable(lotterySelectedMonthId, 'lottery-display-selected');
}

function renderLotterySlotDisplay(slotData) {
    const slot = normalizeLotterySlot(slotData || {});
    const activeCourts = LOTTERY_COURTS.filter((court) => slot[court] > 0);
    if (activeCourts.length === 0) return '<td class="court-empty">—</td>';
    const lines = activeCourts.map((court) => `
        <div class="lottery-slot-line">
            <span>${courtShortLabel(court)}</span>
            <strong>${slot[court]}</strong>
        </div>
    `).join('');
    return `<td><div class="lottery-slot-display">${lines}</div></td>`;
}

function renderLotterySlotEditor(slotData, rowDate, slotKey) {
    const slot = normalizeLotterySlot(slotData || {});
    const rows = LOTTERY_COURTS.map((court) => `
        <div class="lottery-edit-row">
            <label>${escapeHtml(courtShortLabel(court))}</label>
            <select onchange="updateLotteryCell('${rowDate}', '${slotKey}', '${court}', this.value)">
                ${TICKET_OPTIONS.map((value) => `<option value="${value}" ${slot[court] === value ? 'selected' : ''}>${value}</option>`).join('')}
            </select>
        </div>
    `).join('');
    return `<td class="court-edit-cell"><div class="lottery-edit-grid">${rows}</div></td>`;
}

function renderLotteryTable(monthId, containerId) {
    const isEditing = lotteryEditState.active && lotteryEditState.monthId === monthId;
    const tableData = getLotteryDraftRows(monthId, true);
    const monthData = getCourtMonthDataById(monthId);
    let html = '';
    if (!isEditing && !tableData.some((row) => configSlotKeys().some((key) => Object.values(normalizeLotterySlot(row[key] || {})).some((n) => n > 0)))) {
        const box = document.getElementById(containerId);
        if (box) box.innerHTML = `<div class="empty-state"><i class="far fa-clipboard" aria-hidden="true"></i><strong>${monthData.displayNumber} 月還沒有投籤紀錄</strong><p>投完籤後帶入帳號分配，或自己填每個場投了幾張。</p><button type="button" class="court-btn" onclick="toggleLotteryEditMode(true)"><i class="fas fa-pen"></i> 自己填</button></div>`;
        return;
    }

    if (isEditing) {
        html += `
            <div class="court-editbar"><span><b>編輯 ${monthData.displayNumber} 月投籤</b>改完記得儲存</span>
                <button type="button" class="court-btn" onclick="toggleLotteryEditMode(false)">取消</button>
                <button type="button" class="court-btn court-btn--primary" onclick="saveLotteryBids(this)">儲存</button></div>
        `;
    }

    html += `
        <div class="court-dashboard-container" data-lottery-month="${monthId}">
            <div class="court-export-title">${monthData.displayNumber} 月投籤紀錄</div>
            <table class="court-table lottery-table">
                <thead>
                    <tr>
                        <th>日期</th>
                        ${configSlots().map((slot) => `<th>${escapeHtml(slot.label.replace('-', ' - '))}</th>`).join('')}
                    </tr>
                </thead>
                <tbody>
    `;

    if (tableData.length === 0) {
        html += `<tr><td colspan="${configSlots().length + 1}" class="table-empty">目前沒有投籤資料。</td></tr>`;
    } else {
        tableData.forEach((row) => {
            html += `<tr><td><strong>${shortDateLabel(row.date)}</strong></td>`;
            configSlotKeys().forEach((key) => {
                html += isEditing ? renderLotterySlotEditor(row[key], row.date, key) : renderLotterySlotDisplay(row[key]);
            });
            html += '</tr>';
        });
    }

    html += '</tbody></table></div>';
    const container = document.getElementById(containerId);
    if (container) container.innerHTML = html;
}

async function fetchAndDisplayLotteryBids(monthId, elementId) {
    try {
        const data = await apiJson(`/api/lottery_bids/${monthId}`);
        const rows = Array.isArray(data.content) ? data.content.map(normalizeLotteryRow) : [];
        setLotteryCache(monthId, rows);
        renderLotteryTable(monthId, elementId);
    } catch (error) {
        console.error(`Failed to load lottery bids for ${monthId}`, error);
        const container = document.getElementById(elementId);
        if (container) container.innerHTML = loadFailedHtml(error.message, 'loadLotteryBids()');
    }
}

async function loadLotteryMonthHistory() {
    const container = document.getElementById('lottery-display-saved');
    if (!container) return;
    try {
        const data = await apiJson('/api/lottery_bids_summary');
        const months = Array.isArray(data.months) ? data.months : [];
        const isCaptain = currentRole() === 'captain';
        if (months.length === 0) {
            container.innerHTML = '<p class="panel-placeholder">還沒有存過的投籤紀錄。</p>';
            return;
        }
        const cell = (has, text, remove) => (has
            ? `<span class="month-row__data">${text}${isCaptain ? `<button type="button" class="link-btn link-btn--danger" onclick="${remove}">刪除</button>` : ''}</span>`
            : '<span class="month-row__data muted">沒有資料</span>');
        container.innerHTML = `<div class="month-rows">${months.map((item) => `
            <div class="month-row">
                <button type="button" class="link-btn month-row__name" onclick="openLotteryMonth('${escapeHtml(item.month_id)}')">${escapeHtml(item.month_id.replace('-', ' 年 ').replace(/ 0?(\d+)$/, ' $1 月'))}</button>
                ${cell(item.has_court_data, '場地結果', `deleteCourtOnlyMonth('${item.month_id}')`)}
                ${cell(item.has_bid_data, `投了 ${item.total_bids} 張`, `deleteBidOnlyMonth('${item.month_id}')`)}
            </div>`).join('')}</div>`;
    } catch (error) {
        console.error('Failed to load lottery month history', error);
        container.innerHTML = loadFailedHtml(error.message, 'loadLotteryMonthHistory()');
    }
}

async function loadLotteryBids() {
    const current = getMonthData(0);
    const next = getMonthData(1);
    updateLotteryMonthLabels();
    await fetchAndDisplayLotteryBids(current.id, 'lottery-display-current');
    await fetchAndDisplayLotteryBids(next.id, 'lottery-display-next');
    await fetchAndDisplayLotteryBids(lotterySelectedMonthId, 'lottery-display-selected');
    await loadLotteryMonthHistory();
    
    // 恢復該 Session 記住的子分頁
    const savedTab = sessionStorage.getItem('vbt_lottery_tab') || 'current';
    switchLotteryTab(savedTab);
    
    updateLotteryEditButton();
}

function openLotteryMonth(monthId) {
    const picker = document.getElementById('lottery-month-picker');
    if (monthId === getMonthData(0).id) return switchLotteryTab('current');
    if (monthId === getMonthData(1).id) return switchLotteryTab('next');
    if (picker) picker.value = monthId;
    loadSelectedLotteryMonth(null);
}

function switchLotteryTab(tabType) {
    activeLotteryTab = tabType;
    sessionStorage.setItem('vbt_lottery_tab', tabType);
    
    document.getElementById('lottery-tab-current').classList.toggle('active', tabType === 'current');
    document.getElementById('lottery-tab-next').classList.toggle('active', tabType === 'next');
    document.getElementById('lottery-tab-selected').classList.toggle('active', tabType === 'selected');
    document.getElementById('lottery-tab-saved').classList.toggle('active', tabType === 'saved');
    document.getElementById('lottery-display-current').style.display = tabType === 'current' ? 'block' : 'none';
    document.getElementById('lottery-display-next').style.display = tabType === 'next' ? 'block' : 'none';
    document.getElementById('lottery-display-selected').style.display = tabType === 'selected' ? 'block' : 'none';
    document.getElementById('lottery-display-saved').style.display = tabType === 'saved' ? 'block' : 'none';
    updateLotteryEditButton();
}

async function loadSelectedLotteryMonth(trigger) {
    await withButtonLoading(trigger, '\u8f09\u5165\u4e2d', async () => {
        const picker = document.getElementById('lottery-month-picker');
        lotterySelectedMonthId = picker && picker.value ? picker.value : getMonthData(0).id;
        updateLotteryMonthLabels();
        await fetchAndDisplayLotteryBids(lotterySelectedMonthId, 'lottery-display-selected');
        switchLotteryTab('selected');
    });
}

function toggleLotteryEditMode(forceState) {
    const monthId = getActiveLotteryMonthId();
    const shouldEnable = typeof forceState === 'boolean' ? forceState : !(lotteryEditState.active && lotteryEditState.monthId === monthId);
    if (shouldEnable && !lotteryBidsCache[monthId]) return showToast('這個月的紀錄還沒載入，等一下再試', 'error'); // else saving would blank it
    if (shouldEnable) {
        lotteryEditState.active = true;
        lotteryEditState.monthId = monthId;
        lotteryEditState.draftRows = cloneLotteryRows(getLotteryRowsForMonth(monthId, false));
    } else {
        lotteryEditState.active = false;
        lotteryEditState.monthId = null;
        lotteryEditState.draftRows = [];
    }
    refreshLotteryTableByMonth(monthId);
    updateLotteryEditButton();
}

function updateLotteryCell(rowDate, slotKey, court, value) {
    if (!lotteryEditState.active) return;
    const normalizedDate = normalizeCourtDateValue(rowDate);
    const row = lotteryEditState.draftRows.find((item) => item.date === normalizedDate);
    if (!row) return;
    row[slotKey] = normalizeLotterySlot(row[slotKey] || {});
    row[slotKey][court] = Math.max(0, Math.min(POOL_CAP, Number.parseInt(value, 10) || 0));
}

async function saveLotteryBids(button) {
    if (!lotteryEditState.active || !lotteryEditState.monthId) return;
    const monthId = lotteryEditState.monthId;
    const sanitizedRows = lotteryEditState.draftRows.map(normalizeLotteryRow);
    if (button) button.disabled = true;
    try {
        await apiJson('/api/lottery_bids', { method: 'POST', body: { month_id: monthId, content: sanitizedRows } });
        setLotteryCache(monthId, sanitizedRows);
        lotteryEditState.active = false;
        lotteryEditState.monthId = null;
        lotteryEditState.draftRows = [];
        refreshLotteryTableByMonth(monthId);
        await loadLotteryMonthHistory();
        await loadLotteryDashboard();
        updateLotteryEditButton();
        showToast(`${Number(monthId.slice(5))} 月的投籤紀錄已儲存`, 'success');
    } catch (error) {
        console.error('Error saving lottery bids', error);
        showToast(`沒有存到：${error.message}`, 'error');
    }
}

function initProbabilityControls() {
    const currentMonthId = getMonthData(0).id;
    const startInput = document.getElementById('probability-start-month');
    const endInput = document.getElementById('probability-end-month');
    const picker = document.getElementById('lottery-month-picker');
    const savedStartMonth = localStorage.getItem(PROBABILITY_START_MONTH_KEY) || '';
    const savedEndMonth = localStorage.getItem(PROBABILITY_END_MONTH_KEY) || '';
    const savedTicketBudget = localStorage.getItem(STRATEGY_TICKET_BUDGET_KEY) || '';
    const savedWeightRatio = localStorage.getItem(STRATEGY_WEIGHT_RATIO_KEY) || '';
    const ticketBudgetInput = document.getElementById('strategy-ticket-budget');
    const weightRatioInput = document.getElementById('strategy-weight-ratio');

    if (startInput) startInput.value = savedStartMonth || currentMonthId;
    if (endInput) endInput.value = savedEndMonth || currentMonthId;
    if (picker) picker.value = currentMonthId;
    const maxTickets = configTotalTickets();
    if (ticketBudgetInput) {
        ticketBudgetInput.max = String(maxTickets);
        ticketBudgetInput.value = Math.min(Number(savedTicketBudget || maxTickets), maxTickets);
    }
    const defaultRatio = String(APP_CONFIG?.lottery?.late_slot_weight ?? 1.3);
    if (weightRatioInput) weightRatioInput.value = savedWeightRatio || defaultRatio;
}

function toggleScopeTabs(prefix, tabType) {
    SCOPE_TAB_KEYS.forEach((key) => {
        document.getElementById(`${prefix}-tab-${key}`)?.classList.toggle('active', tabType === key);
        const panel = document.getElementById(`${prefix}-${key}-panel`);
        if (panel) panel.style.display = tabType === key ? 'block' : 'none';
    });
    const rangeControls = document.getElementById(`${prefix}-range-controls`);
    if (rangeControls) rangeControls.style.display = tabType === 'selected' ? '' : 'none';
}

function switchProbabilityTab(tabType) {
    const key = getStrategyDraftKey(tabType);
    activeProbabilityTab = key;
    sessionStorage.setItem('vbt_probability_tab', key);
    toggleScopeTabs('probability', key);
}

function switchStrategyTab(tabType) {
    const key = getStrategyDraftKey(tabType);
    activeStrategyTab = key;
    sessionStorage.setItem('vbt_strategy_tab', key);
    toggleScopeTabs('strategy', key);
}

const CONFIDENCE_LABELS = { high: '高', medium: '中', low: '低' };

function confidenceBadge(level) {
    const key = CONFIDENCE_LABELS[level] ? level : 'low';
    return `<span class="confidence-badge confidence-badge--${key}" title="估計可信度">${CONFIDENCE_LABELS[key]}信心</span>`;
}

function renderModelLine(bundle) {
    if (!bundle) return '';
    const model = bundle.model || {};
    const parts = [`階層式貝氏模型（${bundle.records || 0} 筆紀錄，有效樣本 ${model.effective_observations ?? '-'}）`];
    if (bundle.scope === 'semester') parts.push(`以長期模型為先驗，聚焦 ${escapeHtml(bundle.term_label || '本學期')}`);
    if (model.half_life_months) parts.push(`舊資料權重半衰期 ${model.half_life_months} 個月`);
    if (bundle.used_all_history_fallback) parts.push('<strong>所選區間無資料，改用長期模型</strong>');
    return `<div class="strategy-note">${parts.join(' ｜ ')}</div>`;
}

function renderBacktestCard(backtest) {
    if (!backtest || !backtest.pools) {
        return '<div class="model-accuracy-card"><strong>模型準確度</strong><span>歷史資料不足，累積兩個月以上投籤結果後會顯示回測。</span></div>';
    }
    const ratio = backtest.actual_wins ? (backtest.expected_wins / backtest.actual_wins) : null;
    const improvement = backtest.baseline_log_loss
        ? Math.round((1 - backtest.log_loss / backtest.baseline_log_loss) * 1000) / 10
        : null;
    const rows = (backtest.months || []).map((m) => `<tr><td>${escapeHtml(m.month_id)}</td><td>${m.pools}</td><td>${m.expected_wins}</td><td>${m.actual_wins}</td></tr>`).join('');
    return `
        <details class="model-accuracy-card">
            <summary>
                <strong>模型準確度（滾動回測）</strong>
                <span>預測中籤 ${backtest.expected_wins} 次 ／ 實際 ${backtest.actual_wins} 次${ratio ? `（${Math.round(ratio * 100)}%）` : ''}</span>
                <span>Brier ${backtest.brier}${improvement !== null ? ` ｜ 比單純平均${improvement >= 0 ? '好' : '差'} ${Math.abs(improvement)}%` : ''}</span>
            </summary>
            <p class="strategy-note">每個月只用「該月之前」的資料訓練模型，再預測該月每個投籤位置的中籤機率，和實際結果比較。</p>
            <table class="court-table probability-table"><thead><tr><th>月份</th><th>位置數</th><th>預測中籤</th><th>實際中籤</th></tr></thead><tbody>${rows}</tbody></table>
        </details>
    `;
}

function getProbabilityCellTone(winRate, attempts) {
    const isDarkMode = document.documentElement.dataset.themeMode === 'dark';
    const surfaceBase = isDarkMode ? '#23262d' : '#f3f6f9';
    const surfaceSoft = isDarkMode ? '#2a2f37' : '#edf3f8';
    const interactiveStrong = getCssVariableValue('--interactive-strong', isDarkMode ? '#3b82f6' : '#5f86a7');
    if (!attempts) return mixHex(surfaceBase, interactiveStrong, isDarkMode ? 0.06 : 0.02);
    if (attempts < 2) return mixHex(surfaceSoft, interactiveStrong, isDarkMode ? 0.1 : 0.05);

    const scales = isDarkMode
        ? [0.08, 0.12, 0.18, 0.24, 0.3, 0.38, 0.48, 0.6, 0.72, 0.82]
        : [0.04, 0.08, 0.12, 0.18, 0.24, 0.32, 0.42, 0.56, 0.7, 0.82];
    const normalized = Math.max(0, Math.min(100, Number(winRate) || 0));
    const index = Math.min(scales.length - 1, Math.floor(normalized / 10));
    return mixHex(surfaceBase, interactiveStrong, scales[index]);
}


function getProbabilityCellPalette(winRate, attempts) {
    const background = getProbabilityCellTone(winRate, attempts);
    const isDarkMode = document.documentElement.dataset.themeMode === 'dark';
    const interactiveColor = getCssVariableValue('--interactive-color', isDarkMode ? '#60a5fa' : '#4d667c');
    const interactiveStrong = getCssVariableValue('--interactive-strong', isDarkMode ? '#3b82f6' : '#355269');
    const textMain = getCssVariableValue('--text-main', isDarkMode ? '#e0e3e7' : '#203444');
    const textMuted = getCssVariableValue('--text-muted', isDarkMode ? '#a9b0ba' : '#6b7f90');
    if (!attempts) {
        return {
            background,
            text: textMuted,
            subtext: textMuted,
            border: hexToRgba(interactiveColor, isDarkMode ? 0.18 : 0.08)
        };
    }
    if (attempts < 2) {
        return {
            background,
            text: textMain,
            subtext: textMuted,
            border: hexToRgba(interactiveColor, isDarkMode ? 0.24 : 0.1)
        };
    }

    const normalized = Math.max(0, Math.min(100, Number(winRate) || 0));
    if (normalized >= 80) {
        return {
            background,
            text: isDarkMode ? '#f5f7fa' : '#ffffff',
            subtext: isDarkMode ? 'rgba(245, 247, 250, 0.85)' : 'rgba(255, 255, 255, 0.92)',
            border: hexToRgba(interactiveStrong, isDarkMode ? 0.34 : 0.18)
        };
    }
    if (normalized >= 60) {
        return {
            background,
            text: isDarkMode ? '#e7edf5' : '#203444',
            subtext: isDarkMode ? '#cad4df' : '#f4f8fb',
            border: hexToRgba(interactiveStrong, isDarkMode ? 0.28 : 0.16)
        };
    }
    if (normalized >= 30) {
        return {
            background,
            text: isDarkMode ? '#d2d9e2' : '#324a5e',
            subtext: isDarkMode ? '#aeb8c4' : '#4c6478',
            border: hexToRgba(interactiveStrong, isDarkMode ? 0.22 : 0.14)
        };
    }
    return {
        background,
        text: isDarkMode ? textMain : '#4f6477',
        subtext: isDarkMode ? textMuted : '#6b7f90',
        border: hexToRgba(interactiveStrong, isDarkMode ? 0.18 : 0.12)
    };
}

function renderProbabilityMatrix(stats, emptyMessage, selectedWeekdays, selectedCourts, model) {
    const weekdayNames = selectedWeekdays.map((index) => LOTTERY_WEEKDAY_NAMES[index]);
    const filteredStats = (Array.isArray(stats) ? stats : []).filter((item) => weekdayNames.includes(item.weekday) && selectedCourts.includes(item.court));
    if (filteredStats.length === 0) return `<p style="text-align:center; color:#999; padding: 20px;">${emptyMessage}</p>`;

    const modelLine = renderModelLine(model);
    const ticketSteps = Array.from({ length: POOL_CAP }, (_, i) => i + 1);

    let html = `${modelLine}<div class="court-dashboard-container"><div class="probability-matrix"><table class="court-table probability-table"><thead><tr><th>時段 / 場地</th><th>估計競爭籤數</th><th>歷史紀錄</th><th>投 N 張的中籤率</th></tr></thead><tbody>`;
    filteredStats.forEach((item) => {
        const meanBase = item.posterior_mean_base_tickets ?? item.estimated_pool_tickets ?? 0;
        const stddev = item.posterior_stddev ?? 0;
        const interval = item.credible_interval || {};
        const predictiveMap = item.predictive_win_probability_by_tickets || {};
        const predictiveText = ticketSteps.map((tickets) => `${tickets} 張：<strong>${predictiveMap[String(tickets)] ?? '-'}%</strong>`).join('<br>');
        const palette = getProbabilityCellPalette(item.win_rate || 0, item.attempts || 0);
        html += `
            <tr>
                <td><strong>${escapeHtml(item.weekday)} ${escapeHtml(item.time)}</strong><br>${escapeHtml(courtShortLabel(item.court || ''))}</td>
                <td>
                    <div class="probability-cell" style="background:${palette.background}; color:${palette.text}; border-color:${palette.border};">
                        <strong style="color:${palette.text};">約 ${meanBase} 張</strong>
                        <small style="color:${palette.subtext};">80% 區間 ${interval.low ?? '-'}–${interval.high ?? '-'}</small>
                    </div>
                    ${confidenceBadge(item.confidence)}
                </td>
                <td>${item.attempts ? `中籤 ${item.total_wins} / 出手 ${item.attempts} 次 / 投 ${item.total_bids} 張` : '<span class="muted">尚無紀錄（由相似時段推估）</span>'}</td>
                <td>${predictiveText}</td>
            </tr>
        `;
    });
    html += '</tbody></table></div></div>';
    return html;
}

function renderAllocationCompact(allocationByPool) {
    if (!Array.isArray(allocationByPool) || allocationByPool.length === 0) return '0 tickets assigned';
    return allocationByPool.map((item) => `${courtShortLabel(item.court)} ${item.date} ${item.time} × ${item.tickets}`).join('<br>');
}

function renderStrategyMetricChip(label, value, modifier) {
    return `<span class="strategy-metric-chip strategy-metric-chip--${modifier}"><strong>${label}</strong> ${escapeHtml(String(value))}</span>`;
}

function renderStrategyRecommendedEditor(pool, tabKey) {
    const selectedValue = Math.max(0, Math.min(POOL_CAP, Number.parseInt(pool?.recommended_tickets || 0, 10) || 0));
    return `<select class="plan-select" aria-label="${escapeHtml(`${pool.date} ${pool.time} ${courtShortLabel(pool.court)} 張數`)}" onchange="updateStrategyRecommendedTickets('${escapeHtml(tabKey)}', '${escapeHtml(createStrategyPoolKey(pool))}', this.value)">
        ${TICKET_OPTIONS.map((value) => `<option value="${value}" ${selectedValue === value ? 'selected' : ''}>${value} 張</option>`).join('')}
    </select>`;
}

function getStrategyManualAllocationSummary(candidatePools) {
    const totalTickets = (candidatePools || []).reduce(
        (sum, pool) => sum + Math.max(0, Math.min(POOL_CAP, Number.parseInt(pool?.recommended_tickets || 0, 10) || 0)),
        0
    );
    const budget = getStrategyTicketBudget();
    return {
        totalTickets,
        budget,
        isOverBudget: totalTickets > budget,
    };
}

function renderStrategyPoolMatrix(candidatePools, tabKey) {
    if (!Array.isArray(candidatePools) || candidatePools.length === 0) {
        return '<p class="panel-placeholder">沒有符合條件的時段，試試放寬場地或星期。</p>';
    }
    const grouped = new Map();
    candidatePools.forEach((pool) => {
        const rowKey = `${pool.date}|${pool.time}`;
        if (!grouped.has(rowKey)) grouped.set(rowKey, { date: pool.date, time: pool.time, courts: new Map() });
        grouped.get(rowKey).courts.set(pool.court, pool);
    });
    const courts = LOTTERY_COURTS.filter((court) => candidatePools.some((pool) => pool.court === court));
    const rows = [...grouped.values()].sort((a, b) => `${a.date}|${a.time}`.localeCompare(`${b.date}|${b.time}`));

    return `<div class="court-dashboard-container"><table class="plan-table">
        <thead><tr><th>時段</th><th>有場機率</th>${courts.map((court) => `<th>${courtShortLabel(court)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((row, index) => {
            const lose = [...row.courts.values()].reduce((p, pool) => p * (1 - (pool.recommended_tickets > 0 ? (pool.recommended_win_probability || 0) / 100 : 0)), 1);
            const chance = Math.round((1 - lose) * 100);
            const newDay = !index || rows[index - 1].date !== row.date;
            return `<tr class="${newDay ? 'is-new-day' : ''}">
                <th scope="row"><b>${shortDateLabel(row.date)}</b><small>${escapeHtml(slotHalfLabel(row.time) || '')} ${escapeHtml(row.time)}</small></th>
                <td class="plan-chance"><b class="${chance ? '' : 'is-zero'}">${chance}%</b><i style="--v:${chance}%"></i></td>
                ${courts.map((court) => {
                    const pool = row.courts.get(court);
                    if (!pool) return '<td class="is-idle">—</td>';
                    const tickets = pool.recommended_tickets || 0;
                    const guess = pool.fallback_source && pool.fallback_source !== 'exact';
                    const title = `估計有 ${pool.posterior_mean_base_tickets} 張籤在搶，可信度${CONFIDENCE_LABELS[pool.confidence] || '低'}${guess ? '（這個時段沒有紀錄，用相似時段推估）' : ''}`;
                    return `<td class="${tickets ? 'is-on' : 'is-idle'}" title="${title}">
                        ${renderStrategyRecommendedEditor(pool, tabKey)}
                        <small>${tickets ? `中 ${Math.round(pool.recommended_win_probability)}%・` : ''}約 ${Math.round(pool.posterior_mean_base_tickets)} 張在搶${pool.confidence === 'low' ? '<span class="plan-low" title="資料少，參考就好">?</span>' : ''}</small>
                    </td>`;
                }).join('')}
            </tr>`;
        }).join('')}</tbody></table></div>`;
}

function renderStrategyTable(plan, summaryLabel, tabKey = activeStrategyTab) {
    if (!plan || !Array.isArray(plan.candidate_pools) || plan.candidate_pools.length === 0) {
        return '<p class="panel-placeholder">資料不足，還算不出建議。改看「長期」，或放寬場地和星期。</p>';
    }
    const { totalTickets, budget, isOverBudget } = getStrategyManualAllocationSummary(plan.candidate_pools);
    return `
        <div class="plan-usage${isOverBudget ? ' is-over' : ''}">
            <b>${totalTickets} / ${budget} 張</b><span class="plan-usage__bar"><i style="width:${Math.min(100, budget ? totalTickets / budget * 100 : 0)}%"></i></span>
            <small>${isOverBudget ? `超過 ${totalTickets - budget} 張，請減少一些` : escapeHtml(summaryLabel)}</small>
        </div>
        ${renderStrategyPoolMatrix(plan.candidate_pools, getStrategyDraftKey(tabKey))}`;
}

function renderAccountPlanEditorTable(monthId, rows) {
    return `<div class="court-dashboard-container"><table class="plan-table plan-table--edit">
        <thead><tr><th>日期</th>${configSlots().map((slot) => `<th>${escapeHtml(slot.label)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((row) => `<tr class="is-new-day"><th scope="row"><b>${shortDateLabel(row.date)}</b></th>${configSlotKeys().map((key) => {
            const slot = normalizeLotterySlot(row[key] || {});
            return `<td><div class="plan-courts">${LOTTERY_COURTS.map((court) => `
                <label class="${slot[court] ? 'is-on' : ''}"><span>${escapeHtml(courtShortLabel(court))}</span>
                <select onchange="updateAccountPlanCell('${monthId}', '${row.date}', '${key}', '${court}', this.value)">${TICKET_OPTIONS.map((value) => `<option value="${value}" ${slot[court] === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>`).join('')}</div></td>`;
        }).join('')}</tr>`).join('')}</tbody></table></div>`;
}

let accountPlanEditorOpen = false;

function renderIndependentAccountPlanSection() {
    const container = document.getElementById('strategy-account-plan');
    if (!container) return;
    const monthId = getSelectedAccountPlanMonth();
    const selectedWeekdays = getSelectedAccountPlanWeekdays();
    const rows = getStoredAccountPlanRows(monthId);
    const assignmentPlan = getAccountAssignmentPlan(monthId, rows);
    const totalTickets = countPlanTickets(rows);
    const month = Number(monthId.slice(5));
    const ticketHtml = (account) => account.assignments.map((item, index) => {
        const court = escapeHtml(item.court.toLowerCase().replace(/\s+/g, '-'));
        const half = slotHalfLabel(item.time);
        return `<div draggable="true" tabindex="0" data-account="${escapeHtml(account.account)}" data-ticket-index="${index}" aria-label="${escapeHtml(`${account.account}: ${item.date} ${item.time} ${item.court}`)}" class="account-assignment-item account-assignment-item--${court}">
            ${half ? `<span class="account-assignment-half account-assignment-half--${slotOrderIndex(item.time)}">${escapeHtml(half)}</span>` : ''}
            <div class="account-assignment-main"><span class="account-assignment-date">${shortDateLabel(item.date)}</span><span class="account-assignment-time">${escapeHtml(item.time)}</span></div>
            <span class="account-assignment-court account-assignment-court--${court}">${escapeHtml(courtShortLabel(item.court))}</span>
        </div>`;
    }).join('');

    container.innerHTML = `
        <div class="page-tools">
            <div class="plan-headline"><input type="month" id="account-plan-month-picker" value="${escapeHtml(monthId)}" aria-label="月份" onchange="updateAccountPlanMonth(this.value)" placeholder="YYYY-MM" inputmode="numeric"><span>共 <b>${totalTickets}</b> 張籤</span></div>
            <div class="page-tools__end">
                ${totalTickets ? `<button class="court-btn" type="button" onclick="importStrategyToAccountPlan()"><i class="fas fa-magic"></i> 帶入策略</button>
                <button class="court-btn" type="button" onclick="resetAccountAssignments('${monthId}')" title="丟掉手動拖曳的調整，依「同場地 → 日期」重新分配">重新自動分配</button>
                <button class="court-btn" type="button" onclick="clearAccountPlanRows('${monthId}')">清空</button>` : ''}
            </div>
        </div>
        ${totalTickets ? '' : `<div class="empty-state"><i class="fas fa-ticket-alt" aria-hidden="true"></i><strong>${month} 月的籤還沒分配</strong><p>把「算策略」的結果分給每個帳號，一個帳號最多 ${ACCOUNT_CAPACITY} 張。</p><button type="button" class="court-btn court-btn--primary" onclick="importStrategyToAccountPlan()"><i class="fas fa-magic"></i> 帶入策略</button></div>`}
        <details class="plan-editor" ${accountPlanEditorOpen ? 'open' : ''}>
            <summary onclick="accountPlanEditorOpen = !this.parentElement.open">${totalTickets ? '調整每個時段的張數' : '或自己填每個時段的張數'}</summary>
            <div class="court-weekday-filter" id="account-plan-weekday-filter"><span class="court-weekday-filter__label">星期</span>
                ${LOTTERY_WEEKDAY_NAMES.map((name, index) => `<label class="court-weekday-option${selectedWeekdays.includes(index) ? ' is-checked' : ''}"><input type="checkbox" data-account-plan-weekday="${index}" ${selectedWeekdays.includes(index) ? 'checked' : ''} onchange="toggleAccountPlanWeekday('${index}')"> ${name}</label>`).join('')}
            </div>
            ${renderAccountPlanEditorTable(monthId, buildAccountPlanRowsWithWeekdays(monthId, rows, selectedWeekdays))}
        </details>
        ${totalTickets ? `
            <p class="strategy-note">拖曳籤可以換帳號或交換；手機先點籤、再點要放的地方。同一個帳號會盡量投同一個場。</p>
            ${assignmentPlan.unassigned.length ? `<div class="plan-warning"><b>有籤放不進帳號</b>${assignmentPlan.unassigned.map((item) => `<span>${shortDateLabel(item.date)} ${escapeHtml(slotHalfLabel(item.time) || item.time)} ${escapeHtml(courtShortLabel(item.court))} × ${item.unassignedCount}</span>`).join('')}</div>` : ''}
            <div class="account-plan-table plan-accounts">${assignmentPlan.accounts.map((account) => `
                <section class="plan-account">
                    <header><strong class="account-plan-account-name">${escapeHtml(account.account)}</strong><span class="account-plan-usage-pill">${account.ticketsUsed} / ${ACCOUNT_CAPACITY}</span></header>
                    <div class="plan-account__drop" data-drop-account="${escapeHtml(account.account)}">${account.assignments.length ? `<div class="account-assignment-list">${ticketHtml(account)}</div>` : '<span class="muted">還沒有籤，可以拖過來</span>'}</div>
                </section>`).join('')}</div>
            <div class="step-next"><button type="button" class="court-btn court-btn--primary" onclick="goLotteryStep('submit')">下一步：送出 <i class="fas fa-arrow-right"></i></button></div>`
        : ''}`;
    applyTextInputFallback('account-plan-month-picker', 'month');
    syncCustomCheckboxState(container);
    bindAccountAssignmentDrag(container, monthId);
    scheduleAccountPlanSync(monthId, assignmentPlan);
}

const accountPlanSyncState = { timer: null, lastSignature: {} };

function scheduleAccountPlanSync(monthId, assignmentPlan) {
    if (!isCaptainRole()) return;
    const accounts = Object.fromEntries(assignmentPlan.accounts.map((account) => [
        account.account,
        account.assignments.map((item) => ({ date: item.date, time: item.time, court: item.court })),
    ]));
    const signature = JSON.stringify(accounts);
    if (accountPlanSyncState.lastSignature[monthId] === undefined) {
        // first render of this month: remember the server copy instead of overwriting it blindly
        accountPlanSyncState.lastSignature[monthId] = null;
    }
    if (accountPlanSyncState.lastSignature[monthId] === signature) return;
    clearTimeout(accountPlanSyncState.timer);
    accountPlanSyncState.timer = setTimeout(async () => {
        const hasTickets = Object.values(accounts).some((items) => items.length > 0);
        if (!hasTickets && accountPlanSyncState.lastSignature[monthId] === null) return;
        try {
            const response = await fetch(`/api/account_plan/${encodeURIComponent(monthId)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ accounts }),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            accountPlanSyncState.lastSignature[monthId] = signature;
        } catch (error) {
            console.warn('帳號分配同步失敗', error);
        }
    }, 800);
}

async function loadSubmissionHelper(monthId) {
    const body = document.getElementById('submission-helper-body');
    if (!body) return;
    body.innerHTML = '<p class="panel-placeholder">產生中...</p>';
    try {
        // make sure the latest assignment is on the server first
        const rows = getStoredAccountPlanRows(monthId);
        const plan = getAccountAssignmentPlan(monthId, rows);
        const accounts = Object.fromEntries(plan.accounts.map((account) => [
            account.account,
            account.assignments.map((item) => ({ date: item.date, time: item.time, court: item.court })),
        ]));
        await apiJson(`/api/account_plan/${encodeURIComponent(monthId)}`, { method: 'POST', body: { accounts } });
        accountPlanSyncState.lastSignature[monthId] = JSON.stringify(accounts);
        const data = await apiJson(`/api/ntu/submission_plan/${encodeURIComponent(monthId)}`);
        if (!(data.accounts || []).some((account) => account.tickets.length)) {
            body.innerHTML = '<div class="empty-state"><i class="fas fa-ticket-alt"></i><strong>還沒有分配籤</strong><p>先在「分到帳號」把籤分好，這裡就會出現每個帳號要勾的時段。</p><button type="button" class="court-btn" onclick="goLotteryStep(\'accounts\')">去分配</button></div>';
            return;
        }
        const used = data.accounts.filter((account) => account.tickets.length);
        const idle = data.accounts.filter((account) => !account.tickets.length).map((account) => account.label);
        const cards = used.map((account, index) => `
            <div class="submission-card">
                <div class="submission-card__head">
                    <span class="submission-card__step">${index + 1}</span>
                    <div>
                        <strong>${escapeHtml(account.label)}</strong>
                        <small>${escapeHtml(account.username || '還沒填帳號（設定 → 台大場租帳號）')}</small>
                    </div>
                    <span class="account-plan-usage-pill">${account.tickets.length} 張</span>
                </div>
                    <ol class="submission-card__steps">
                        <li><a href="${escapeHtml(data.login_url)}" target="_blank" rel="noopener">開啟台大場地系統登入</a>${account.username ? `，帳號 <code>${escapeHtml(account.username)}</code> <button type="button" class="link-btn" onclick="copyText('${escapeHtml(account.username)}')">複製</button>` : ''}</li>
                        <li>進入排球場的「抽籤申請」頁面（切到對應週次）</li>
                        <li>把右邊這顆拖到書籤列，在那個頁面點它：<a class="bookmarklet" href="${escapeHtml(account.helper_script)}" onclick="event.preventDefault(); showToast('不是在這裡點喔！把它拖到瀏覽器的書籤列，再到台大場地系統的頁面上點', 'info', 6000)">勾選 ${escapeHtml(account.label)} 的 ${account.tickets.length} 張籤</a></li>
                        <li>看一下勾得對不對，按網站上的「送出」，再登出換下一個帳號</li>
                    </ol>
                    <details><summary>籤位明細</summary><ul class="submission-card__tickets">${account.tickets.map((t) => `<li><strong class="submission-half">${escapeHtml(slotHalfLabel(t.time))}</strong> ${escapeHtml(courtShortLabel(t.court))}　${escapeHtml(t.date)}　<span class="strategy-note">${escapeHtml(t.time)}</span></li>`).join('')}</ul></details>
            </div>
        `).join('');
        body.innerHTML = `<div class="submission-grid">${cards}</div>${idle.length ? `<p class="strategy-note">${escapeHtml(idle.join('、'))} 沒有分到籤，不用登入。</p>` : ''}`;
    } catch (error) {
        body.innerHTML = `<p class="panel-placeholder panel-placeholder--error">${escapeHtml(error.message || '產生失敗')}</p>`;
    }
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        showToast('已複製', 'success');
    } catch (error) {
        showToast('複製失敗，請手動選取', 'error');
    }
}

function refreshLotteryDashboard(trigger) {
    return withButtonLoading(trigger, '\u5206\u6790\u4e2d', () => loadLotteryDashboard());
}

function refreshStrategyPanel(trigger) {
    return withButtonLoading(trigger, '\u5206\u6790\u4e2d', () => loadLotteryDashboard());
}

function getStrategyWeights() {
    const ratioInput = document.getElementById('strategy-weight-ratio');
    const ratio = Number.parseFloat(ratioInput ? ratioInput.value : '1.3');
    const late = Number.isFinite(ratio) && ratio > 0 ? ratio : 1.3;
    return {
        early: 1,
        late,
    };
}

function getStrategyTicketBudget() {
    const input = document.getElementById('strategy-ticket-budget');
    const maxTickets = configTotalTickets();
    const budget = Number.parseInt(input ? input.value : String(maxTickets), 10);
    return Number.isFinite(budget) && budget >= 0 ? Math.min(budget, maxTickets) : maxTickets;
}

async function loadLotteryDashboard() {
    const startInput = document.getElementById('probability-start-month');
    const endInput = document.getElementById('probability-end-month');
    if (!startInput || !endInput) return;

    let startMonth = startInput.value || getMonthData(0).id;
    let endMonth = endInput.value || startMonth;
    if (startMonth > endMonth) {
        [startMonth, endMonth] = [endMonth, startMonth];
        startInput.value = startMonth;
        endInput.value = endMonth;
    }

    localStorage.setItem(PROBABILITY_START_MONTH_KEY, startMonth);
    localStorage.setItem(PROBABILITY_END_MONTH_KEY, endMonth);

    const targetMonth = getMonthData(1).id;
    const probabilityWeekdays = getSelectedProbabilityWeekdays();
    const strategyWeekdays = getSelectedStrategyWeekdays();
    const probabilityCourts = getSelectedProbabilityCourts();
    const strategyCourts = getSelectedStrategyCourts();
    const strategyIncludedDates = getStrategyIncludedDates();
    const strategyExcludedDates = getStrategyExcludedDates();
    const strategyWeights = getStrategyWeights();
    const strategyTicketBudget = getStrategyTicketBudget();
    localStorage.setItem(STRATEGY_TICKET_BUDGET_KEY, String(strategyTicketBudget));
    localStorage.setItem(STRATEGY_WEIGHT_RATIO_KEY, String(strategyWeights.late));

    const params = new URLSearchParams({
        start_month: startMonth,
        end_month: endMonth,
        target_month: targetMonth,
        strategy_weight_ratio: String(strategyWeights.late),
        strategy_ticket_budget: String(strategyTicketBudget),
    });
    strategyWeekdays.forEach((weekday) => params.append('strategy_weekday', String(weekday)));
    strategyCourts.forEach((court) => params.append('strategy_court', court));
    strategyIncludedDates.forEach((dateValue) => params.append('strategy_include_date', dateValue));
    strategyExcludedDates.forEach((dateValue) => params.append('strategy_exclude_date', dateValue));

    const probabilityPanels = Object.fromEntries(SCOPE_TAB_KEYS.map((key) => [key, document.getElementById(`probability-${key}-panel`)]));
    const strategyPanels = Object.fromEntries(SCOPE_TAB_KEYS.map((key) => [key, document.getElementById(`strategy-${key}-panel`)]));
    const setPanels = (panels, html) => Object.values(panels).forEach((panel) => { if (panel) panel.innerHTML = html; });
    setPanels(probabilityPanels, '<p class="panel-placeholder">機率分析載入中...</p>');
    setPanels(strategyPanels, '<p class="panel-placeholder">策略分析載入中...</p>');

    try {
        if (lotteryDashboardAbortController) {
            lotteryDashboardAbortController.abort();
        }
        lotteryDashboardAbortController = new AbortController();
        const response = await fetch(`/api/lottery_dashboard?${params.toString()}`, {
            signal: lotteryDashboardAbortController.signal,
        });
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.toLowerCase().includes('application/json')) {
            const hint = response.status === 404
                ? '找不到機率分析 API，請確認後端已部署最新版本。'
                : [502, 503, 504].includes(response.status)
                    ? '後端服務暫時無法使用或請求逾時，請稍後再試。'
                    : response.status >= 500
                        ? '後端處理機率分析時發生錯誤，請查看伺服器日誌。'
                        : '機率分析 API 回傳格式異常，預期為 JSON，請確認服務網址與路由設定。';
            throw new Error(`HTTP ${response.status}：${hint}`);
        }
        const data = await response.json();
        if (!response.ok) {
            throw new Error(data?.error || `HTTP ${response.status}`);
        }
        latestLotteryDashboardData = data;
        initializeStrategyPlanDrafts();
        const summary = document.getElementById('probability-summary');

        const emptyMessages = {
            semester: '本學期還沒有投籤結果，改看「長期」分頁。',
            all: '目前還沒有足夠的歷史資料。',
            selected: '所選月份區間內沒有可用的對應資料。',
        };
        SCOPE_TAB_KEYS.forEach((key) => {
            const bundle = data[SCOPE_TABS[key].dataKey] || {};
            if (probabilityPanels[key]) {
                probabilityPanels[key].innerHTML = renderProbabilityMatrix(bundle.pool_summaries, emptyMessages[key], probabilityWeekdays, probabilityCourts, bundle);
            }
            if (strategyPanels[key]) {
                strategyPanels[key].innerHTML = renderStrategyTable(getStrategyPlanDraft(key), scopeSummaryLabel(key), key);
            }
        });
        if (summary) {
            const sem = data.semester || {};
            summary.innerHTML = `${renderBacktestCard(data.backtest)}<div class="strategy-note">本學期 ${escapeHtml(sem.term_label || '')}：${escapeHtml((sem.months_used || []).join(', ') || '尚無資料')} ｜ 長期：${escapeHtml((data.all_time?.months_used || []).join(', ') || '無')}</div>`;
        }
        renderIndependentAccountPlanSection();

        switchProbabilityTab(sessionStorage.getItem('vbt_probability_tab') || activeProbabilityTab);
        switchStrategyTab(sessionStorage.getItem('vbt_strategy_tab') || activeStrategyTab);
    } catch (error) {
        if (error.name === 'AbortError') return;
        console.error('載入投籤儀表板失敗', error);
        const summary = document.getElementById('probability-summary');
        if (summary) summary.innerHTML = `<span style="color:#c0392b;">載入失敗：${escapeHtml(error.message || '未知錯誤')}</span>`;
        setPanels(probabilityPanels, loadFailedHtml(error.message, 'loadLotteryDashboard()'));
        setPanels(strategyPanels, loadFailedHtml(error.message, 'loadLotteryDashboard()'));
        renderIndependentAccountPlanSection();
    } finally {
        lotteryDashboardAbortController = null;
    }
}

async function downloadStrategyTableAsPng() {
    const target = document.getElementById(`strategy-${getStrategyDraftKey(activeStrategyTab)}-panel`);
    if (!target) return;

    const captureNode = target.querySelector('.court-dashboard-container');
    if (!captureNode) return showToast('還沒有算出策略。', 'error');
    showToast('圖片準備中…', 'info', 1500);
    const canvas = await captureFixedSizePngCanvas(captureNode, {
        width: 1000,
        backgroundColor: '#ffffff',
    }).catch(() => null);
    if (!canvas) return showToast('圖片沒做成，請檢查網路再試一次', 'error');

    const link = document.createElement('a');
    link.download = `strategy-${latestLotteryDashboardData?.strategy?.target_month || ''}-${getStrategyDraftKey(activeStrategyTab)}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
}

window.addEventListener('load', initLotteryWeekdayFilters);
window.addEventListener('load', initProbabilityControls);
window.addEventListener('load', () => {
    ['strategy-weight-ratio', 'strategy-ticket-budget'].forEach((id) => {
        const input = document.getElementById(id);
        if (!input) return;
        input.addEventListener('change', loadLotteryDashboard);
    });
});
