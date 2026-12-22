// ==========================================
// 6. Court Status & Scraper Management (融合升級版)
// ==========================================

function getServerBootstrapDate() {
    const rawValue = window.APP_BOOTSTRAP && window.APP_BOOTSTRAP.serverToday;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(rawValue || ''))) return null;

    const [year, month, day] = String(rawValue).split('-').map(Number);
    const parsedDate = new Date(year, month - 1, day);
    return Number.isNaN(parsedDate.getTime()) ? null : parsedDate;
}

function getBaseAppDate() {
    return getServerBootstrapDate() || new Date();
}

function getMonthData(offsetMonth = 0) {
    const date = getBaseAppDate();
    date.setDate(1); // from the 29th-31st, "next month" must not skip a short month
    date.setMonth(date.getMonth() + offsetMonth);
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    return { id: `${yyyy}-${mm}`, displayNumber: date.getMonth() + 1, year: yyyy, label: `${yyyy}-${mm}` };
}

const COURT_WEEKDAY_KEY = 'vbt_court_weekdays';
const COURT_INCLUDED_DATES_KEY = 'vbt_court_included_dates';
const COURT_EXCLUDED_DATES_KEY = 'vbt_court_excluded_dates';
const COURT_WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'];
const courtStatusCache = {};
const courtEditState = {
    active: false,
    monthId: null,
    draftRows: []
};
let activeCourtTab = 'current';

function getDefaultCourtWeekdays() {
    return [0, 1, 2, 3, 4, 5, 6];
}

function getSelectedCourtWeekdays() {
    const checkboxes = document.querySelectorAll('[data-court-weekday]');
    if (checkboxes.length > 0) {
        const selected = Array.from(checkboxes)
            .filter(checkbox => checkbox.checked)
            .map(checkbox => Number(checkbox.dataset.courtWeekday));
        return selected.length > 0 ? selected : getDefaultCourtWeekdays();
    }

    try {
        const saved = JSON.parse(localStorage.getItem(COURT_WEEKDAY_KEY) || '[]');
        if (Array.isArray(saved) && saved.length > 0) {
            return saved.map(Number);
        }
    } catch (error) {
        console.warn('Failed to read saved court weekdays', error);
    }

    return getDefaultCourtWeekdays();
}

function getCourtDateFilterMap() {
    try {
        const saved = JSON.parse(localStorage.getItem(COURT_INCLUDED_DATES_KEY) || '{}');
        return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    } catch (error) {
        console.warn('Failed to read saved court date filters', error);
        return {};
    }
}

function saveCourtDateFilterMap(nextMap) {
    localStorage.setItem(COURT_INCLUDED_DATES_KEY, JSON.stringify(nextMap));
}

function getCourtExcludedDateFilterMap() {
    try {
        const saved = JSON.parse(localStorage.getItem(COURT_EXCLUDED_DATES_KEY) || '{}');
        return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    } catch (error) {
        console.warn('Failed to read saved court excluded date filters', error);
        return {};
    }
}

function saveCourtExcludedDateFilterMap(nextMap) {
    localStorage.setItem(COURT_EXCLUDED_DATES_KEY, JSON.stringify(nextMap));
}

function getCourtIncludedDates(monthId) {
    const savedMap = getCourtDateFilterMap();
    const values = Array.isArray(savedMap[monthId]) ? savedMap[monthId] : [];
    return values
        .map((value) => normalizeCourtDateValue(value))
        .filter((value) => value && value.startsWith(`${monthId}-`))
        .filter((value, index, array) => array.indexOf(value) === index)
        .sort();
}

function setCourtIncludedDates(monthId, values) {
    const savedMap = getCourtDateFilterMap();
    const nextValues = (Array.isArray(values) ? values : [])
        .map((value) => normalizeCourtDateValue(value))
        .filter((value) => value && value.startsWith(`${monthId}-`))
        .filter((value, index, array) => array.indexOf(value) === index)
        .sort();
    if (nextValues.length > 0) {
        savedMap[monthId] = nextValues;
    } else {
        delete savedMap[monthId];
    }
    saveCourtDateFilterMap(savedMap);
}

function getCourtExcludedDates(monthId) {
    const savedMap = getCourtExcludedDateFilterMap();
    const values = Array.isArray(savedMap[monthId]) ? savedMap[monthId] : [];
    return values
        .map((value) => normalizeCourtDateValue(value))
        .filter((value) => value && value.startsWith(`${monthId}-`))
        .filter((value, index, array) => array.indexOf(value) === index)
        .sort();
}

function setCourtExcludedDates(monthId, values) {
    const savedMap = getCourtExcludedDateFilterMap();
    const nextValues = (Array.isArray(values) ? values : [])
        .map((value) => normalizeCourtDateValue(value))
        .filter((value) => value && value.startsWith(`${monthId}-`))
        .filter((value, index, array) => array.indexOf(value) === index)
        .sort();
    if (nextValues.length > 0) {
        savedMap[monthId] = nextValues;
    } else {
        delete savedMap[monthId];
    }
    saveCourtExcludedDateFilterMap(savedMap);
}

const COURT_ONLY_KEY = 'vbt_court_only';

function courtOnlyBooked() {
    return localStorage.getItem(COURT_ONLY_KEY) !== '0';
}

function setCourtOnlyBooked(on) {
    localStorage.setItem(COURT_ONLY_KEY, on ? '1' : '0');
    refreshCourtTableByMonth(getActiveCourtMonthId());
}

function shortDateLabel(dateValue) {
    const iso = normalizeCourtDateValue(dateValue); // some rows say "2026-12-24 (四)"
    if (!iso) return String(dateValue || '');
    const d = new Date(`${iso}T00:00:00`);
    return `${d.getMonth() + 1}/${d.getDate()}（${COURT_WEEKDAY_NAMES[d.getDay()]}）`;
}

// The dates added or hidden by hand, and how many filters are on (shown on the 篩選 button).
function renderCourtFilterState() {
    const monthId = getActiveCourtMonthId();
    const included = getCourtIncludedDates(monthId);
    const excluded = getCourtExcludedDates(monthId);
    const tag = (date, fn, cls, label) => `<button type="button" class="court-tag ${cls}" title="取消" onclick="${fn}('${monthId}', '${date}')">${label} ${shortDateLabel(date)} <i class="fas fa-times"></i></button>`;
    const tags = document.getElementById('court-date-tags');
    if (tags) {
        tags.innerHTML = included.map((d) => tag(d, 'removeCourtIncludedDate', '', '顯示')).join('')
            + excluded.map((d) => tag(d, 'removeCourtExcludedDate', 'court-tag--off', '隱藏')).join('');
    }
    const picker = document.getElementById('court-date-picker');
    if (picker) {
        const [year, month] = monthId.split('-').map(Number);
        picker.min = `${monthId}-01`;
        picker.max = `${monthId}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`;
        if (picker.value && !picker.value.startsWith(monthId)) picker.value = '';
    }
    const count = included.length + excluded.length + (getSelectedCourtWeekdays().length < 7 ? 1 : 0);
    const badge = document.getElementById('court-filter-count');
    if (badge) {
        badge.textContent = count || '';
        badge.hidden = !count;
    }
}

function pickedCourtDate(monthId) {
    const value = normalizeCourtDateValue(document.getElementById('court-date-picker')?.value);
    if (value && value.startsWith(`${monthId}-`)) return value;
    showToast(value ? `請選 ${Number(monthId.slice(5))} 月的日期。` : '請先選日期。', 'error');
    return '';
}

function addCourtIncludedDate(monthId = getActiveCourtMonthId()) {
    const date = pickedCourtDate(monthId);
    if (!date) return;
    setCourtIncludedDates(monthId, [...getCourtIncludedDates(monthId), date]);
    setCourtExcludedDates(monthId, getCourtExcludedDates(monthId).filter((value) => value !== date));
    refreshCourtTableByMonth(monthId);
}

function removeCourtIncludedDate(monthId, dateValue) {
    setCourtIncludedDates(monthId, getCourtIncludedDates(monthId).filter((value) => value !== dateValue));
    refreshCourtTableByMonth(monthId);
}

function addCourtExcludedDate(monthId = getActiveCourtMonthId()) {
    const date = pickedCourtDate(monthId);
    if (!date) return;
    setCourtExcludedDates(monthId, [...getCourtExcludedDates(monthId), date]);
    setCourtIncludedDates(monthId, getCourtIncludedDates(monthId).filter((value) => value !== date));
    refreshCourtTableByMonth(monthId);
}

function removeCourtExcludedDate(monthId, dateValue) {
    setCourtExcludedDates(monthId, getCourtExcludedDates(monthId).filter((value) => value !== dateValue));
    refreshCourtTableByMonth(monthId);
}

function initCourtWeekdayFilters() {
    const checkboxes = document.querySelectorAll('[data-court-weekday]');
    if (checkboxes.length === 0) return;

    let selectedWeekdays = getDefaultCourtWeekdays();
    try {
        const saved = JSON.parse(localStorage.getItem(COURT_WEEKDAY_KEY) || '[]');
        if (Array.isArray(saved) && saved.length > 0) {
            selectedWeekdays = saved.map(Number);
        }
    } catch (error) {
        console.warn('Failed to parse saved court weekdays', error);
    }

    checkboxes.forEach(checkbox => {
        checkbox.checked = selectedWeekdays.includes(Number(checkbox.dataset.courtWeekday));
        checkbox.addEventListener('change', () => {
            const selected = Array.from(checkboxes)
                .filter(item => item.checked)
                .map(item => Number(item.dataset.courtWeekday));

            if (selected.length === 0) {
                checkbox.checked = true;
                return;
            }

            localStorage.setItem(COURT_WEEKDAY_KEY, JSON.stringify(selected));
            loadCourtStatus();
        });
    });
}

function normalizeCourtDateValue(dateValue) {
    if (!dateValue) return '';
    const normalized = String(dateValue).trim().replace(/\//g, '-');
    const match = normalized.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!match) return '';
    const [, year, month, day] = match;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatCourtDateLabel(dateObj) {
    const yyyy = dateObj.getFullYear();
    const mm = String(dateObj.getMonth() + 1).padStart(2, '0');
    const dd = String(dateObj.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} (${COURT_WEEKDAY_NAMES[dateObj.getDay()]})`;
}

function buildCourtCalendarRowsWithWeekdays(monthId, data, weekdays) {
    const selectedWeekdays = new Set(weekdays);
    const [year, month] = monthId.split('-').map(Number);
    const lastDay = new Date(year, month, 0).getDate();
    const dataMap = new Map();

    (Array.isArray(data) ? data : []).forEach(row => {
        const normalizedDate = normalizeCourtDateValue(row.date);
        if (!normalizedDate) return;
        dataMap.set(normalizedDate, row);
    });

    const rows = [];
    for (let day = 1; day <= lastDay; day++) {
        const dateObj = new Date(year, month - 1, day);
        if (!selectedWeekdays.has(dateObj.getDay())) continue;

        const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const existingRow = dataMap.get(dateKey);

        rows.push({
            date: formatCourtDateLabel(dateObj),
            ...Object.fromEntries(configSlotKeys().map((key) => [key, existingRow ? existingRow[key] : null])),
        });
    }

    return rows;
}

function cloneCourtRows(rows) {
    return JSON.parse(JSON.stringify(Array.isArray(rows) ? rows : []));
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function simplifyCourtName(value) {
    return String(value ?? '')
        .replace(/Volleyball\s+Court\s*/gi, '場 ')
        .replace(/Court\s*/gi, '場 ')
        .trim();
}

function normalizeCourtSlot(slotData) {
    if (!slotData) return null;

    const line1 = simplifyCourtName((slotData.line1 ?? slotData.court ?? '').toString().trim());
    const line2 = (slotData.line2 ?? slotData.dept ?? '').toString().trim();
    const color = slotData.color === 'blue' ? 'blue' : slotData.color === 'yellow' ? 'yellow' : 'none';

    if (!line1 && !line2 && color === 'none') return null;

    return { line1, line2, color };
}

function normalizeCourtSlotList(slotData) {
    if (!slotData) return [];
    const normalizedItems = Array.isArray(slotData)
        ? slotData.map((item) => normalizeCourtSlot(item)).filter(Boolean)
        : [normalizeCourtSlot(slotData)].filter(Boolean);
    const seen = new Set();
    return normalizedItems.filter((item) => {
        const key = `${item.line1}|${item.line2}|${item.color}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function getEditableCourtSlotList(slotData) {
    if (!slotData) return [];
    const rawItems = Array.isArray(slotData) ? slotData : [slotData];
    const seen = new Set();
    const normalizedItems = [];

    rawItems.forEach((item) => {
        const normalized = normalizeCourtSlot(item) || {
            line1: String(item?.line1 ?? item?.court ?? '').trim(),
            line2: String(item?.line2 ?? item?.dept ?? '').trim(),
            color: item?.color === 'blue' ? 'blue' : item?.color === 'yellow' ? 'yellow' : 'none'
        };
        const key = `${normalized.line1}|${normalized.line2}|${normalized.color}`;
        if (seen.has(key)) return;
        seen.add(key);
        normalizedItems.push(normalized);
    });

    return normalizedItems;
}

function normalizeCourtRow(row) {
    return {
        date: row.date,
        ...Object.fromEntries(configSlotKeys().map((key) => [
            key,
            Array.isArray(row[key]) ? normalizeCourtSlotList(row[key]) : normalizeCourtSlot(row[key]),
        ])),
    };
}

function getCourtMonthDataById(monthId) {
    const now = getMonthData(0);
    if (now.id === monthId) return now;

    const next = getMonthData(1);
    if (next.id === monthId) return next;

    const [year, month] = monthId.split('-').map(Number);
    return { id: monthId, displayNumber: month, year };
}

function getActiveCourtMonthId() {
    return activeCourtTab === 'next' ? getMonthData(1).id : getMonthData(0).id;
}

function getCourtRowsForMonth(monthId, visibleOnly = true) {
    const cache = courtStatusCache[monthId];
    if (!cache) return [];
    return visibleOnly ? cache.visibleRows : cache.allRows;
}

function getCourtDraftRows(monthId, visibleOnly = true) {
    const sourceRows = courtEditState.active && courtEditState.monthId === monthId
        ? courtEditState.draftRows
        : getCourtRowsForMonth(monthId, false);

    if (!visibleOnly) return sourceRows;

    const selectedWeekdays = new Set(getSelectedCourtWeekdays());
    const includedDates = new Set(getCourtIncludedDates(monthId));
    const excludedDates = new Set(getCourtExcludedDates(monthId));
    return sourceRows.filter(row => {
        const dateValue = normalizeCourtDateValue(row.date);
        if (!dateValue) return true;
        const matchesWeekday = selectedWeekdays.has(new Date(`${dateValue}T00:00:00`).getDay());
        const matchesIncludedDate = includedDates.has(dateValue);
        if (excludedDates.has(dateValue)) return false;
        if (matchesIncludedDate) return true;
        return matchesWeekday;
    });
}

function setCourtCache(monthId, rows) {
    const normalizedRows = rows.map(normalizeCourtRow);
    courtStatusCache[monthId] = {
        allRows: normalizedRows,
        visibleRows: buildCourtCalendarRowsWithWeekdays(monthId, normalizedRows, getSelectedCourtWeekdays())
    };
}

function refreshCourtTableByMonth(monthId) {
    const current = getMonthData(0);
    const next = getMonthData(1);

    if (monthId === current.id) {
        renderCourtTable(current.id, 'display-current');
    } else if (monthId === next.id) {
        renderCourtTable(next.id, 'display-next');
    }
}

async function loadCourtStatus() {
    const current = getMonthData(0);
    const next = getMonthData(1);
    const labelCur = document.getElementById('label-current-month');
    const labelNext = document.getElementById('label-next-month');
    if (labelCur) labelCur.innerText = `${current.displayNumber} 月`;
    if (labelNext) labelNext.innerText = `${next.displayNumber} 月`;
    const onlyBooked = document.getElementById('court-only-booked');
    if (onlyBooked) onlyBooked.checked = courtOnlyBooked();

    await Promise.all([
        fetchAndDisplayCourt(current.id, 'display-current'),
        fetchAndDisplayCourt(next.id, 'display-next'),
    ]);
    switchCourtTab(sessionStorage.getItem('vbt_court_tab') || 'current');
    renderPracticeMenuBoard();
}

async function deleteCourtOnlyMonth(monthId) {
    if (!monthId) return;
    if (!(await uiConfirm(`刪除 ${lotteryMonthName(monthId)}的場地結果？投籤紀錄會留著。`))) return;
    try {
        const response = await fetch(`/api/court_status/${monthId}?scope=court`, { method: 'DELETE' });
        const data = await response.json();
        if (!response.ok) {
            showToast(data.error || '刪除場地狀態資料失敗。', 'error');
            return;
        }
        await loadCourtStatus();
        if (typeof loadLotteryDashboard === 'function') await loadLotteryDashboard();
        if (typeof loadLotteryMonthHistory === 'function') await loadLotteryMonthHistory();
    } catch (error) {
        console.error('Failed to delete court-only month', error);
        showToast('刪除場地狀態資料失敗。', 'error');
    }
}

async function deleteBidOnlyMonth(monthId) {
    if (!monthId) return;
    if (!(await uiConfirm(`刪除 ${lotteryMonthName(monthId)}的投籤紀錄？場地結果會留著。`))) return;
    try {
        const response = await fetch(`/api/lottery_bids/${monthId}`, { method: 'DELETE' });
        const data = await response.json();
        if (!response.ok) {
            showToast(data.error || '刪除投籤資料失敗。', 'error');
            return;
        }
        await loadCourtStatus();
        if (typeof loadLotteryDashboard === 'function') await loadLotteryDashboard();
        if (typeof loadLotteryMonthHistory === 'function') await loadLotteryMonthHistory();
    } catch (error) {
        console.error('Failed to delete bid-only month', error);
        showToast('刪除投籤資料失敗。', 'error');
    }
}

function transformCourtData(rawData) {
    if (!Array.isArray(rawData)) return [];
    if (rawData.length === 0) return [];

    if (rawData[0].slot1 !== undefined && typeof rawData[0].slot1 === 'object') {
        return rawData.map(normalizeCourtRow);
    }

    if ('slot1_court' in rawData[0] || 'slot1_name' in rawData[0]) {
        return rawData.map(row => ({
            date: row.date || row.Date,
            slot1: normalizeCourtSlot((row.slot1_court || row.slot1_name) ? {
                line1: row.slot1_court || row.slot1_name,
                line2: row.slot1_dept || '',
                color: 'yellow'
            } : null),
            slot2: normalizeCourtSlot((row.slot2_court || row.slot2_name) ? {
                line1: row.slot2_court || row.slot2_name,
                line2: row.slot2_dept || '',
                color: 'yellow'
            } : null)
        }));
    }

    const grouped = {};
    rawData.forEach(item => {
        const d = normalizeCourtDateValue(item.date || item.Date);
        if (!d) return;

        if (!grouped[d]) {
            grouped[d] = { date: d, ...Object.fromEntries(configSlotKeys().map((key) => [key, []])) };
        }

        const time = (item.time || item.Time || '').toString();
        const court = item.court || item.Court || item.court_name || '';
        const dept = item.dept || item.Dept || item.department || item['Booked By'] || '';
        if (!court) return;

        const courtInfo = normalizeCourtSlot({
            line1: court,
            line2: dept,
            color: 'yellow'
        });

        const slotKey = slotKeyForTime(time);
        if (slotKey && grouped[d][slotKey]) {
            const exists = grouped[d][slotKey].some((item) => item.line1 === courtInfo.line1 && item.line2 === courtInfo.line2 && item.color === courtInfo.color);
            if (!exists) grouped[d][slotKey].push(courtInfo);
        }
    });

    return Object.values(grouped).sort((a, b) => a.date.localeCompare(b.date));
}

// Fetch one month of court results into courtStatusCache (no rendering). Used by the schedule page
// and by the member home panel ("有場沒場").
async function loadCourtMonthRows(monthId, options = {}) {
    if (!options.force && courtStatusCache[monthId]) return getCourtRowsForMonth(monthId, false);
    const responseData = await apiJson(`/api/court_status/${monthId}`);
    let rawData = responseData.drawresult || responseData.data || responseData;

    if (rawData.content && typeof rawData.content === 'string') {
        try { rawData = JSON.parse(rawData.content); } catch (e) {}
    } else if (typeof rawData === 'string') {
        try { rawData = JSON.parse(rawData); } catch (e) {}
    }

    const formattedData = transformCourtData(rawData);
    const completedData = buildCourtCalendarRowsWithWeekdays(monthId, formattedData, getDefaultCourtWeekdays());
    setCourtCache(monthId, completedData);
    return getCourtRowsForMonth(monthId, false);
}

async function fetchAndDisplayCourt(monthId, elementId) {
    try {
        await Promise.all([
            loadCourtMonthRows(monthId, { force: true }),
            fetchPracticeMonth(monthId).catch(() => null), // the courts still show without it
        ]);
        renderCourtTable(monthId, elementId);
    } catch (error) {
        console.error(`Failed to load court status for ${monthId}`, error);
        const displayDiv = document.getElementById(elementId);
        if (displayDiv) displayDiv.innerHTML = loadFailedHtml(error.message, 'loadCourtStatus()');
    }
}

function courtSlots(slotData) {
    return normalizeCourtSlotList(slotData).filter((slot) => slot.line1 || slot.line2);
}

function rowHasCourt(row) {
    return configSlotKeys().some((key) => courtSlots(row[key]).length > 0);
}

// The day in the practice calendar when we practise on it, with or without a court.
function practiceOnDate(date) {
    const day = practiceCalState.data[date.slice(0, 7)]?.days.find((d) => d.date === date);
    return day?.practice ? day : null;
}

function friendliesOnDate(date) {
    return (practiceCalState.data[date.slice(0, 7)]?.days.find((d) => d.date === date)?.matches || []).filter((m) => m.friendly);
}

function showPastCourtDays(button) {
    button.closest('.court-list').classList.add('show-past');
    button.remove();
}

function practiceCoversSlot(day, slot) {
    return Boolean(day) && day.start_min < slot.end_hour * 60 && day.end_min > slot.start_hour * 60;
}

// What is still to come: practices, those without a court, and courts on days nobody planned a practice.
function courtSummaryHtml(month, rows, today) {
    const days = rows.map((row) => {
        const date = normalizeCourtDateValue(row.date);
        return { date, practice: practiceOnDate(date), court: rowHasCourt(row) };
    });
    const practices = days.filter((d) => d.practice);
    const next = days.filter((d) => d.date >= today);
    const nextPractices = next.filter((d) => d.practice);
    const waiting = nextPractices.filter((d) => !d.court).length;
    const spare = next.filter((d) => d.court && !d.practice).length;
    const parts = [];
    if (nextPractices.length) parts.push(`${nextPractices.length < practices.length ? '接下來還要練' : `${month} 月練球`} <b>${nextPractices.length}</b> 天${waiting ? `，其中 <b>${waiting}</b> 天還沒有場` : '，都有場'}`);
    else if (practices.length) parts.push(`${month} 月練了 <b>${practices.length}</b> 天`);
    if (spare) parts.push(`另外 <b>${spare}</b> 天有場但沒排練球`);
    return parts.join('；');
}

// "光電所女排 ( 抽籤 )" -> the team, with how it was booked in lighter text
function renderCourtTeam(text) {
    const match = /^(.*?)\s*[(（]\s*([^()（）]+?)\s*[)）]\s*$/.exec(text);
    return match && match[1] ? `${escapeHtml(match[1])}<i>${escapeHtml(match[2])}</i>` : escapeHtml(text);
}

function renderCourtSlotCell(slotData, showTeam, wanted = false) {
    const slots = courtSlots(slotData);
    if (!slots.length && wanted) return '<div class="court-day__slot court-day__slot--wanted" role="cell"><span>還沒有場</span></div>';
    if (!slots.length) return '<div class="court-day__slot court-day__slot--none" role="cell"><span aria-label="沒場">—</span></div>';
    return `<div class="court-day__slot" role="cell">${slots.map((slot) => `
        <span class="court-chip${slot.color === 'blue' ? ' court-chip--blue' : ''}"><b>${escapeHtml(slot.line1 || '場地')}</b>${showTeam && slot.line2 ? `<small class="slot-line2">${renderCourtTeam(slot.line2)}</small>` : ''}</span>`).join('')}</div>`;
}

function renderCourtTable(monthId, containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    const isAuth = Boolean(currentRole());
    const isEditing = courtEditState.active && courtEditState.monthId === monthId;
    const month = getCourtMonthDataById(monthId).displayNumber;
    const allRows = getCourtDraftRows(monthId, false);
    const included = getCourtIncludedDates(monthId);
    const rows = getCourtDraftRows(monthId, true).filter((row) => isEditing || !courtOnlyBooked()
        || rowHasCourt(row) || practiceOnDate(normalizeCourtDateValue(row.date)) || friendliesOnDate(normalizeCourtDateValue(row.date)).length || included.includes(normalizeCourtDateValue(row.date)));
    renderCourtFilterState();
    const showPast = container.querySelector('.show-past') !== null;

    const booked = allRows.filter(rowHasCourt);
    const now = getBaseAppDate();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const summary = courtSummaryHtml(month, allRows, today);
    const anyPractice = allRows.some((row) => practiceOnDate(normalizeCourtDateValue(row.date)));

    if (!isEditing && !rows.length) {
        container.innerHTML = booked.length || anyPractice
            ? `<div class="empty-state"><i class="fas fa-filter"></i><strong>篩選後沒有符合的日子</strong><p>${month} 月有練球或有場的日子，但都被篩選條件藏起來了。</p><button type="button" class="court-btn" onclick="resetCourtFilters()">清除篩選</button></div>`
            : `<div class="empty-state"><i class="far fa-calendar"></i><strong>${month} 月還沒有練球和場地</strong><p>抽籤結果公布、同步之後就會出現在這裡。</p>${isCaptainRole() ? '<button type="button" class="court-btn" onclick="toggleCourtSync(true)"><i class="fas fa-sync-alt"></i> 同步場地</button>' : ''}</div>`;
        return;
    }

    const past = rows.filter((row) => normalizeCourtDateValue(row.date) < today).length;
    const foldPast = !isEditing && !showPast && past > 0 && past < rows.length; // what is coming goes first
    container.innerHTML = `
        ${isEditing ? `<div class="court-editbar"><span><b>編輯 ${month} 月場地</b>改完記得儲存</span>
            <button type="button" class="court-btn" onclick="toggleEditMode(false)">取消</button>
            <button type="button" class="court-btn court-btn--primary" onclick="saveCourtStatus(this)">儲存</button></div>`
        : `<p class="court-summary">${summary}</p>`}
        <div class="court-list${isEditing ? ' is-editing' : ''}${foldPast ? '' : ' show-past'}" data-court-month="${monthId}" role="table" aria-label="${month} 月場地" style="--slots:${configSlotKeys().length}">
            <div class="court-export-title">${month} 月場地</div>
            <div class="court-day court-day--head" role="row"><span role="columnheader">日期</span>${configSlots().map((slot) => `<span role="columnheader">${escapeHtml(slot.label.replace(/\s*-\s*/, '–'))}</span>`).join('')}</div>
            ${foldPast ? `<button type="button" class="court-past" onclick="showPastCourtDays(this)"><i class="fas fa-chevron-down" aria-hidden="true"></i> 看這個月過去的 ${past} 天</button>` : ''}
            ${rows.map((row) => {
                const date = normalizeCourtDateValue(row.date);
                const d = new Date(`${date}T00:00:00`);
                const practice = practiceOnDate(date);
                return `<div class="court-day${practice ? ' is-practice' : ''}${date < today ? ' is-past' : ''}${date === today ? ' is-today' : ''}" role="row">
                    <div class="court-day__date" role="rowheader"><b>${d.getMonth() + 1}/${d.getDate()}</b><small>${date === today ? '今天' : `週${COURT_WEEKDAY_NAMES[d.getDay()]}`}</small>${practice ? `<span class="court-day__practice">練球 ${pcShort(practice.start_min)}–${pcShort(practice.end_min)}</span>` : ''}${friendliesOnDate(date).map((m) => `<span class="court-day__friendly" title="${escapeHtml(`友誼賽 ${matchTimeText(m)}${isAuth && m.opponent ? ` vs ${m.opponent}` : ''}`)}">友誼賽 ${escapeHtml(matchTimeShort(m))}</span>`).join('')}</div>
                    ${configSlots().map((slot) => (isEditing ? renderCourtSlotEditor(row[slot.key], row.date, slot.key) : renderCourtSlotCell(row[slot.key], isAuth, date >= today && practiceCoversSlot(practice, slot)))).join('')}
                </div>`;
            }).join('')}
        </div>`;
}

function resetCourtFilters() {
    const monthId = getActiveCourtMonthId();
    setCourtIncludedDates(monthId, []);
    setCourtExcludedDates(monthId, []);
    localStorage.removeItem(COURT_WEEKDAY_KEY);
    document.querySelectorAll('[data-court-weekday]').forEach((box) => { box.checked = true; });
    refreshCourtTableByMonth(getMonthData(0).id);
    refreshCourtTableByMonth(getMonthData(1).id);
}

// Hide the team names, e.g. before sharing the picture outside the team.
function toggleNames(button) {
    const hidden = document.getElementById('schedule').classList.toggle('hide-teams');
    if (button) button.querySelector('span').textContent = hidden ? '顯示單位名稱' : '隱藏單位名稱';
    button?.closest('details')?.removeAttribute('open');
}

function toggleCourtSync(open) {
    const panel = document.getElementById('court-sync');
    if (!panel) return;
    panel.hidden = typeof open === 'boolean' ? !open : !panel.hidden;
    if (panel.hidden) return;
    fillScrapeDateRange(activeCourtTab === 'next' ? 1 : 0);
    panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function switchCourtTab(tabType) {
    const target = tabType === 'next' ? 'next' : 'current';
    if (courtEditState.active && target !== activeCourtTab) {
        if (!(await uiConfirm('捨棄還沒儲存的場地修改？', { ok: '捨棄' }))) return;
        toggleEditMode(false);
    }
    activeCourtTab = target;
    sessionStorage.setItem('vbt_court_tab', target);
    ['current', 'next'].forEach((name) => {
        const on = name === target;
        const tab = document.getElementById(`tab-${name}`);
        tab.classList.toggle('active', on);
        tab.setAttribute('aria-selected', String(on));
        document.getElementById(`display-${name}`).style.display = on ? 'block' : 'none';
    });
    renderCourtFilterState();
}

function toggleEditMode(forceState) {
    const monthId = getActiveCourtMonthId();
    const shouldEnable = typeof forceState === 'boolean'
        ? forceState
        : !(courtEditState.active && courtEditState.monthId === monthId);

    if (shouldEnable) {
        courtEditState.active = true;
        courtEditState.monthId = monthId;
        courtEditState.draftRows = cloneCourtRows(getCourtRowsForMonth(monthId, false));
    } else {
        courtEditState.active = false;
        courtEditState.monthId = null;
        courtEditState.draftRows = [];
    }

    refreshCourtTableByMonth(monthId);
}

async function saveCourtStatus(button) {
    if (!courtEditState.active || !courtEditState.monthId) return;

    const monthId = courtEditState.monthId;
    // "7" is short for "場 7"; an entry with nothing in it is dropped
    const rows = courtEditState.draftRows.map((row) => ({
        date: row.date,
        ...Object.fromEntries(configSlotKeys().map((key) => [key, courtSlots(row[key]).map((slot) => ({
            ...slot, line1: /^\d+$/.test(slot.line1) ? `場 ${slot.line1}` : slot.line1, color: slot.color === 'none' ? 'yellow' : slot.color,
        }))])),
    }));
    await withButtonLoading(button, '儲存中', async () => {
        try {
            await apiJson('/api/court_status', { method: 'POST', body: { month_id: monthId, content: JSON.stringify(rows) } });
            setCourtCache(monthId, rows);
            toggleEditMode(false);
            showToast(`${Number(monthId.slice(5))} 月場地已儲存`, 'success');
            if (practiceCalState?.month) loadPracticeCalendar(practiceCalState.month);
        } catch (error) {
            showToast(error.message || '場地儲存失敗，請再試一次。', 'error');
        }
    });
}

function updateCourtSlotEntry(rowDate, slotKey, index, field, value) {
    if (!courtEditState.active) return;

    const row = courtEditState.draftRows.find((item) => item.date === rowDate);
    if (!row) return;

    const slotList = getEditableCourtSlotList(row[slotKey]);
    while (slotList.length <= index) {
        slotList.push({ line1: '', line2: '', color: 'none' });
    }

    const nextEntry = normalizeCourtSlot(slotList[index]) || { line1: '', line2: '', color: 'none' };
    nextEntry[field] = value;
    slotList[index] = nextEntry;
    row[slotKey] = slotList;
}

function addCourtSlotEntry(rowDate, slotKey, button) {
    if (!courtEditState.active) return;

    const row = courtEditState.draftRows.find((item) => item.date === rowDate);
    if (!row) return;

    const slotList = getEditableCourtSlotList(row[slotKey]);
    if (slotList.some((slot) => !slot.line1 && !slot.line2)) return; // an empty one is already there
    slotList.push({ line1: '', line2: '', color: 'none' });
    row[slotKey] = slotList;
    redrawCourtSlot(row, slotKey, button.closest('.court-day__slot'))?.querySelector('.court-edit:last-of-type .court-edit__court')?.focus();
}

// Redraw only the edited cell, so the page doesn't jump while editing a long month.
function redrawCourtSlot(row, slotKey, cell) {
    cell.insertAdjacentHTML('afterend', renderCourtSlotEditor(row[slotKey], row.date, slotKey));
    const next = cell.nextElementSibling;
    cell.remove();
    return next;
}

function removeCourtSlotEntry(rowDate, slotKey, index, button) {
    if (!courtEditState.active) return;

    const row = courtEditState.draftRows.find((item) => item.date === rowDate);
    if (!row) return;

    const slotList = getEditableCourtSlotList(row[slotKey]);
    if (index < 0 || index >= slotList.length) return;
    slotList.splice(index, 1);
    row[slotKey] = slotList;
    redrawCourtSlot(row, slotKey, button.closest('.court-day__slot'));
}

function renderCourtSlotEditor(slotData, rowDate, slotKey) {
    const slots = getEditableCourtSlotList(slotData);
    const change = (index, field) => `updateCourtSlotEntry('${rowDate}', '${slotKey}', ${index}, '${field}', this.value)`;
    return `<div class="court-day__slot court-day__slot--edit" role="cell">
        ${slots.map((slot, index) => `
        <div class="court-edit">
            <input type="text" class="court-edit__court" value="${escapeHtml(slot.line1)}" placeholder="場 4" aria-label="場地" oninput="${change(index, 'line1')}">
            <input type="text" value="${escapeHtml(slot.line2)}" placeholder="單位" aria-label="單位" oninput="${change(index, 'line2')}">
            <button type="button" class="icon-btn icon-btn--plain" title="拿掉這個場" aria-label="拿掉這個場" onclick="removeCourtSlotEntry('${rowDate}', '${slotKey}', ${index}, this)"><i class="fas fa-times"></i></button>
        </div>`).join('')}
        <button type="button" class="court-edit__add" onclick="addCourtSlotEntry('${rowDate}', '${slotKey}', this)"><i class="fas fa-plus"></i> 加場地</button>
    </div>`;
}

async function downloadCourtTableAsPng(monthId = getActiveCourtMonthId()) {
    const target = document.querySelector(`.court-list[data-court-month="${monthId}"]`);
    if (!target) return showToast('這個月還沒有場地可以下載。', 'error');

    showToast('圖片準備中…', 'info', 1500);
    try {
        const canvas = await captureFixedSizePngCanvas(target, { width: 760, cloneClassName: 'is-export' });

        const link = document.createElement('a');
        link.href = canvas.toDataURL('image/png');
        link.download = `court-status-${monthId}.png`;
        link.click();
    } catch (error) {
        console.error('Failed to export court table as PNG', error);
        showToast('圖片沒做成，請檢查網路再試一次', 'error');
    }
}

// html2canvas can't read color(srgb …), which is what browsers report for color-mix(). While it
// draws, hand it the same colours written as rgba().
async function withPlainColors(draw) {
    const original = window.getComputedStyle;
    const plain = (value) => (typeof value === 'string' && value.includes('color(srgb')
        ? value.replace(/color\(srgb ([^)]+)\)/g, (_, parts) => {
            const [rgb, alpha = '1'] = parts.split('/').map((part) => part.trim());
            return `rgba(${rgb.split(/\s+/).map((n) => Math.round(Number(n) * 255)).join(', ')}, ${alpha})`;
        }) : value);
    window.getComputedStyle = (...args) => new Proxy(original.apply(window, args), {
        get(target, key) {
            const value = target[key];
            return typeof value === 'function' ? (...rest) => plain(value.apply(target, rest)) : plain(value);
        },
    });
    try {
        return await draw();
    } finally {
        window.getComputedStyle = original;
    }
}

// Drawing a picture of the page needs a library most visits never use: fetch it the first time.
let html2canvasLoading = null;
function loadHtml2canvas() {
    if (typeof html2canvas === 'function') return Promise.resolve();
    html2canvasLoading ??= new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
        script.onload = resolve;
        script.onerror = () => { html2canvasLoading = null; script.remove(); reject(new Error('html2canvas did not load')); };
        document.head.appendChild(script);
    });
    return html2canvasLoading;
}

async function captureFixedSizePngCanvas(target, options = {}) {
    await loadHtml2canvas();

    const exportWidth = Math.max(320, Number(options.width) || 1000);
    const backgroundColor = Object.prototype.hasOwnProperty.call(options, 'backgroundColor')
        ? options.backgroundColor
        : '#ffffff';

    const cloneWrapper = document.createElement('div');
    cloneWrapper.style.position = 'fixed';
    cloneWrapper.style.left = '-100000px';
    cloneWrapper.style.top = '0';
    cloneWrapper.style.width = `${exportWidth}px`;
    cloneWrapper.style.maxWidth = `${exportWidth}px`;
    cloneWrapper.style.padding = '0';
    cloneWrapper.style.margin = '0';
    cloneWrapper.style.background = backgroundColor || 'transparent';
    cloneWrapper.style.zIndex = '-1';

    const clone = target.cloneNode(true);
    if (options.cloneClassName) {
        clone.classList.add(options.cloneClassName);
    }
    clone.style.width = `${exportWidth}px`;
    clone.style.maxWidth = `${exportWidth}px`;
    clone.style.margin = '0';
    clone.style.boxSizing = 'border-box';
    clone.querySelectorAll('*').forEach((element) => {
        element.style.animation = 'none';
        element.style.transition = 'none';
    });

    cloneWrapper.appendChild(clone);
    document.body.appendChild(cloneWrapper);

    try {
        return await withPlainColors(() => html2canvas(clone, {
            backgroundColor,
            scale: 2,
            useCORS: true,
            width: exportWidth,
            windowWidth: exportWidth,
            scrollX: 0,
            scrollY: 0,
        }));
    } finally {
        cloneWrapper.remove();
    }
}

async function downloadPracticeMenuBoardAsPng() {
    const target = document.querySelector('[data-practice-menu-export="true"]');
    if (!target) return;

    showToast('圖片準備中…', 'info', 1500);
    const nextPractice = getNextPracticeInfo(menuState.practiceMenu.weekdays || []);
    const filenameDate = normalizeCourtDateValue(nextPractice.date) || menuState.practiceMenu.updated_at || 'practice-menu';

    try {
        const canvas = await captureFixedSizePngCanvas(target, {
            width: 430,
            backgroundColor: '#ffffff',
            cloneClassName: 'capture-mobile-menu',
        });
        const link = document.createElement('a');
        link.href = canvas.toDataURL('image/png');
        link.download = `practice-menu-${filenameDate}.png`;
        link.click();
    } catch (error) {
        console.error('Failed to export practice menu as PNG', error);
        showToast('圖片沒做成，請檢查網路再試一次', 'error');
    }
}

async function executeScraper(buttonEl) {
    const startEl = document.getElementById('config-start');
    const endEl = document.getElementById('config-end');
    const ignoreEl = document.getElementById('config-ignore-res');

    const startDate = startEl ? startEl.value : '';
    const endDate = endEl ? endEl.value : '';
    const ignoreRes = ignoreEl ? ignoreEl.checked : false;
    const monthId = startDate ? startDate.substring(0, 7) : '';

    if (!startDate || !endDate) {
        showToast('請先選開始和結束日期。', 'error');
        return;
    }

    if (!(await uiConfirm(`同步 ${startDate} 到 ${endDate} 的場地？會從台大場地系統抓最新的中籤結果，大約要一分鐘。`, { ok: '開始同步' }))) return;

    await withButtonLoading(buttonEl, '同步中', async () => {
        try {
            await apiJson('/api/trigger_scrape', {
                method: 'POST',
                body: { month_id: monthId, start_date: startDate, end_date: endDate, ignore_reservation: ignoreRes, swap_in: [], swap_out: [] },
            });
            await pollScrapeStatus(monthId);
        } catch (error) {
            console.error('Error triggering scraper', error);
            showToast(error.message || '同步失敗，請稍後再試。', 'error');
        }
    });
}

async function pollScrapeStatus(targetMonth, maxAttempts = 20) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 2000));

        try {
            const response = await fetch('/api/scrape_status');
            const data = await response.json();

            if (data.target_month && targetMonth && data.target_month !== targetMonth) {
                continue;
            }

            if (data.status === 'error') {
                showToast(data.message || '讀取台大場地系統失敗，請稍後再試。', 'error');
                return;
            }

            if (data.status === 'warning') {
                showToast(data.message || '沒有抓到新的資料，先顯示之前的結果。', 'error');
                await loadCourtStatus();
                return;
            }

            if (data.status === 'success') {
                await loadCourtStatus();
                toggleCourtSync(false);
                showToast('場地已同步', 'success');
                return;
            }
        } catch (error) {
            console.error('Error polling scrape status', error);
            showToast('查不到同步進度，請稍後重新整理。', 'error');
            return;
        }
    }

    showToast('同步比平常久，請稍後重新整理看看。', 'error');
}

function fillScrapeDateRange(monthOffset) {
    const today = getBaseAppDate();
    const rangeStart = new Date(today.getFullYear(), today.getMonth() + monthOffset, 1);
    const rangeEnd = new Date(today.getFullYear(), today.getMonth() + monthOffset + 1, 0);

    const formatDate = (date) => {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    };

    document.getElementById('config-start').value = formatDate(rangeStart);
    document.getElementById('config-end').value = formatDate(rangeEnd);
}
