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

function getCourtDatePickerId(monthId) {
    return `court-date-picker-${monthId}`;
}

function renderCourtIncludedDateTags(monthId) {
    const includedValues = getCourtIncludedDates(monthId);
    const excludedValues = getCourtExcludedDates(monthId);
    if (includedValues.length === 0 && excludedValues.length === 0) return '';
    return `
        <div class="court-date-tags">
            ${includedValues.map((dateValue) => `
                <span class="court-date-tag">
                    <span>${escapeHtml(dateValue)}</span>
                    <button type="button" onclick="removeCourtIncludedDate('${monthId}', '${dateValue}')">&times;</button>
                </span>
            `).join('')}
            ${excludedValues.map((dateValue) => `
                <span class="court-date-tag court-date-tag--exclude">
                    <span>${escapeHtml(dateValue)}</span>
                    <button type="button" onclick="removeCourtExcludedDate('${monthId}', '${dateValue}')">&times;</button>
                </span>
            `).join('')}
        </div>
    `;
}

function renderCourtDateFilterControls(monthId) {
    const [year, month] = monthId.split('-').map(Number);
    const lastDay = new Date(year, month, 0).getDate();
    return `
        <div class="court-date-panel">
            <div class="court-date-tools">
                <input type="date" id="${getCourtDatePickerId(monthId)}" class="court-date-picker" min="${monthId}-01" max="${monthId}-${String(lastDay).padStart(2, '0')}">
                <button type="button" class="court-btn" onclick="addCourtIncludedDate('${monthId}')">加入日期</button>
                <button type="button" class="court-btn" onclick="addCourtExcludedDate('${monthId}')">刪除日期</button>
            </div>
            ${renderCourtIncludedDateTags(monthId)}
        </div>
    `;
}

function addCourtIncludedDate(monthId) {
    const picker = document.getElementById(getCourtDatePickerId(monthId));
    const normalizedDate = normalizeCourtDateValue(picker ? picker.value : '');
    if (!normalizedDate) {
        showToast('請先選擇日期。', 'error');
        return;
    }
    if (!normalizedDate.startsWith(`${monthId}-`)) {
        showToast(`請選擇 ${monthId} 的日期。`, 'error');
        return;
    }
    const nextValues = Array.from(new Set([...getCourtIncludedDates(monthId), normalizedDate])).sort();
    setCourtIncludedDates(monthId, nextValues);
    setCourtExcludedDates(monthId, getCourtExcludedDates(monthId).filter((value) => value !== normalizedDate));
    refreshCourtTableByMonth(monthId);
}

function removeCourtIncludedDate(monthId, dateValue) {
    const nextValues = getCourtIncludedDates(monthId).filter((value) => value !== dateValue);
    setCourtIncludedDates(monthId, nextValues);
    refreshCourtTableByMonth(monthId);
}

function addCourtExcludedDate(monthId) {
    const picker = document.getElementById(getCourtDatePickerId(monthId));
    const normalizedDate = normalizeCourtDateValue(picker ? picker.value : '');
    if (!normalizedDate) {
        showToast('請先選擇日期。', 'error');
        return;
    }
    if (!normalizedDate.startsWith(`${monthId}-`)) {
        showToast(`請選擇 ${monthId} 的日期。`, 'error');
        return;
    }
    const nextValues = Array.from(new Set([...getCourtExcludedDates(monthId), normalizedDate])).sort();
    setCourtExcludedDates(monthId, nextValues);
    setCourtIncludedDates(monthId, getCourtIncludedDates(monthId).filter((value) => value !== normalizedDate));
    refreshCourtTableByMonth(monthId);
}

function removeCourtExcludedDate(monthId, dateValue) {
    const nextValues = getCourtExcludedDates(monthId).filter((value) => value !== dateValue);
    setCourtExcludedDates(monthId, nextValues);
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

function updateCourtEditButton() {
    const editBtn = document.getElementById('edit-table-btn');
    if (!editBtn) return;
    if (activeCourtTab === 'saved') {
        editBtn.style.display = 'none';
        return;
    }
    editBtn.style.display = 'inline-flex';

    const isEditingActiveTab = courtEditState.active && courtEditState.monthId === getActiveCourtMonthId();
    editBtn.innerHTML = isEditingActiveTab
        ? '<i class="fas fa-times"></i> 取消編輯'
        : '<i class="fas fa-edit"></i> 編輯表格';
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
        if (includedDates.size > 0) return matchesWeekday || matchesIncludedDate;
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

function getCourtCellClass(slotData) {
    const slots = normalizeCourtSlotList(slotData);
    if (slots.length === 0) {
        const single = normalizeCourtSlot(slotData);
        if (!single) return 'court-empty';
        if (single.color === 'blue') return 'court-booked court-booked--blue';
        if (single.color === 'yellow') return 'court-booked court-booked--yellow';
        return 'court-empty';
    }
    if (slots.some((slot) => slot.color === 'blue')) return 'court-booked court-booked--blue';
    if (slots.some((slot) => slot.color === 'yellow')) return 'court-booked court-booked--yellow';
    return 'court-empty';
}

function renderCourtSlotDisplay(slotData, isAuth) {
    const normalizedList = normalizeCourtSlotList(slotData);
    if (normalizedList.length === 0) {
        const normalized = normalizeCourtSlot(slotData);
        if (!normalized) return `<td class="court-empty">-</td>`;
        let content = `<div class="slot-line1">${escapeHtml(normalized.line1)}</div>`;
        if (isAuth && normalized.line2) {
            content += `<div class="dept-name slot-line2">${escapeHtml(normalized.line2)}</div>`;
        }
        return `<td class="${getCourtCellClass(normalized)}">${content}</td>`;
    }

    const content = normalizedList.map((normalized) => {
        let block = `<div class="slot-line1">${escapeHtml(normalized.line1)}</div>`;
        if (isAuth && normalized.line2) {
            block += `<div class="dept-name slot-line2">${escapeHtml(normalized.line2)}</div>`;
        }
        return `<div class="court-slot-entry">${block}</div>`;
    }).join('');

    return `<td class="${getCourtCellClass(normalizedList)}">${content}</td>`;
}

async function loadCourtStatus() {
    const current = getMonthData(0);
    const next = getMonthData(1);

    const labelCur = document.getElementById('label-current-month');
    const labelNext = document.getElementById('label-next-month');
    if (labelCur) labelCur.innerText = current.label;
    if (labelNext) labelNext.innerText = next.label;

    await fetchAndDisplayCourt(current.id, 'display-current');
    await fetchAndDisplayCourt(next.id, 'display-next');
    
    // 恢復該 Session 記住的子分頁
    const savedTab = sessionStorage.getItem('vbt_court_tab') || 'current';
    switchCourtTab(savedTab);
    
    updateCourtEditButton();
    renderPracticeMenuBoard();
}

async function deleteCourtOnlyMonth(monthId) {
    if (!monthId) return;
    if (!(await uiConfirm(`確定要刪除 ${monthId} 的場地狀態資料嗎？投籤紀錄會保留。`))) return;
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
    if (!(await uiConfirm(`確定要刪除 ${monthId} 的投籤資料嗎？場地狀態會保留。`))) return;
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
    const response = await fetch(`/api/court_status/${monthId}`);
    const responseData = await response.json();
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
        await loadCourtMonthRows(monthId, { force: true });
        renderCourtTable(monthId, elementId);
    } catch (error) {
        console.error(`Failed to load court status for ${monthId}`, error);
        const displayDiv = document.getElementById(elementId);
        if (displayDiv) displayDiv.innerHTML = '<p style="color:red; text-align:center;">載入資料失敗。</p>';
    }
}

function renderCourtTable(monthId, containerId) {
    const role = currentRole();
    const isAuth = role === 'member' || role === 'captain';
    const isEditing = courtEditState.active && courtEditState.monthId === monthId;
    const tableData = getCourtDraftRows(monthId, true);
    const monthData = getCourtMonthDataById(monthId);

    let html = '';

    html += `
        <div class="court-controls court-controls--wrap">
            <div class="court-controls__actions">
                ${isAuth && isEditing ? `
                    <button class="court-btn" onclick="saveCourtStatus()">儲存表格</button>
                    <button class="court-btn" onclick="toggleEditMode(false)">取消編輯</button>
                ` : `
                    ${isAuth ? '<button class="court-btn" onclick="toggleNames()">隱藏 / 顯示名稱</button>' : ''}
                    <button class="court-btn" onclick="downloadCourtTableAsPng('${monthId}')">下載 PNG</button>
                `}
            </div>
            ${!isEditing ? renderCourtDateFilterControls(monthId) : ''}
        </div>
    `;

    html += `
        <div class="court-dashboard-container" data-court-month="${monthId}">
            <div class="court-export-title">場地狀態 ${monthData.id}</div>
            <table class="court-table">
                <thead>
                    <tr>
                        <th>日期</th>
                        ${configSlots().map((slot) => `<th>${escapeHtml(slot.label)}</th>`).join('')}
                    </tr>
                </thead>
                <tbody>
    `;

    if (tableData.length === 0) {
        const emptyMessage = getCourtIncludedDates(monthId).length > 0 ? '目前沒有符合指定日期的場地資料。' : '目前沒有場地資料。';
        html += `<tr><td colspan="${configSlots().length + 1}" class="panel-placeholder">${emptyMessage}</td></tr>`;
    } else {
        tableData.forEach((row) => {
            html += `<tr><td><strong>${row.date}</strong></td>`;
            configSlotKeys().forEach((key) => {
                html += isEditing
                    ? renderCourtSlotEditor(row[key], row.date, key)
                    : renderCourtSlotDisplay(row[key], isAuth);
            });
            html += `</tr>`;
        });
    }

    html += `</tbody></table></div>`;

    const displayDiv = document.getElementById(containerId);
    if (displayDiv) displayDiv.innerHTML = html;
}

function toggleNames() {
    const names = document.querySelectorAll('.slot-line2');
    names.forEach(name => {
        name.style.display = name.style.display === 'none' ? 'block' : 'none';
    });
}

function switchCourtTab(tabType) {
    activeCourtTab = tabType;
    sessionStorage.setItem('vbt_court_tab', tabType);
    
    document.getElementById('tab-current').classList.remove('active');
    document.getElementById('tab-next').classList.remove('active');
    document.getElementById(`tab-${tabType}`).classList.add('active');

    document.getElementById('display-current').style.display = tabType === 'current' ? 'block' : 'none';
    document.getElementById('display-next').style.display = tabType === 'next' ? 'block' : 'none';
    updateCourtEditButton();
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
    updateCourtEditButton();
}

async function saveCourtStatus() {
    if (!courtEditState.active || !courtEditState.monthId) return;

    const monthId = courtEditState.monthId;
    const sanitizedRows = courtEditState.draftRows.map(normalizeCourtRow);

    try {
        const response = await fetch('/api/court_status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                month_id: monthId,
                content: JSON.stringify(sanitizedRows)
            })
        });

        if (response.ok) {
            setCourtCache(monthId, sanitizedRows);
            courtEditState.active = false;
            courtEditState.monthId = null;
            courtEditState.draftRows = [];
            refreshCourtTableByMonth(monthId);
            updateCourtEditButton();
            showToast(`${monthId} 的場地狀態已成功儲存。`, 'success');
        }
    } catch (error) {
        console.error('Error saving court status', error);
    }
}

function updateCourtCell(rowDate, slotKey, field, value) {
    if (!courtEditState.active) return;

    const row = courtEditState.draftRows.find(item => item.date === rowDate);
    if (!row) return;

    const currentSlotSource = Array.isArray(row[slotKey]) ? row[slotKey][0] : row[slotKey];
    const currentSlot = normalizeCourtSlot(currentSlotSource) || {
        line1: '',
        line2: '',
        color: 'none'
    };

    currentSlot[field] = value;
    row[slotKey] = normalizeCourtSlot(currentSlot);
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

function addCourtSlotEntry(rowDate, slotKey) {
    if (!courtEditState.active) return;

    const row = courtEditState.draftRows.find((item) => item.date === rowDate);
    if (!row) return;

    const slotList = getEditableCourtSlotList(row[slotKey]);
    slotList.push({ line1: '', line2: '', color: 'none' });
    row[slotKey] = slotList;
    refreshCourtTableByMonth(courtEditState.monthId);
}

function removeCourtSlotEntry(rowDate, slotKey, index) {
    if (!courtEditState.active) return;

    const row = courtEditState.draftRows.find((item) => item.date === rowDate);
    if (!row) return;

    const slotList = getEditableCourtSlotList(row[slotKey]);
    if (index < 0 || index >= slotList.length) return;
    slotList.splice(index, 1);
    row[slotKey] = slotList;
    refreshCourtTableByMonth(courtEditState.monthId);
}

function renderCourtSlotEditor(slotData, rowDate, slotKey) {
    const slotList = getEditableCourtSlotList(slotData);
    const editableSlots = slotList.length > 0 ? slotList : [{ line1: '', line2: '', color: 'none' }];
    const editorRows = editableSlots.map((slot, index) => {
        const normalized = normalizeCourtSlot(slot) || { line1: '', line2: '', color: 'none' };
        return `
            <div class="court-edit-slot-row">
                <div class="court-edit-slot-row__header">
                    <strong>場次 ${index + 1}</strong>
                    <button class="court-btn court-btn--ghost court-btn--sm" type="button" onclick="removeCourtSlotEntry('${rowDate}', '${slotKey}', ${index})">刪除</button>
                </div>
                <div class="court-edit-field">
                    <label>顏色</label>
                    <select onchange="updateCourtSlotEntry('${rowDate}', '${slotKey}', ${index}, 'color', this.value)">
                        <option value="none" ${normalized.color === 'none' ? 'selected' : ''}>無色</option>
                        <option value="yellow" ${normalized.color === 'yellow' ? 'selected' : ''}>黃色</option>
                        <option value="blue" ${normalized.color === 'blue' ? 'selected' : ''}>藍色</option>
                    </select>
                </div>
                <div class="court-edit-field">
                    <label>第一行</label>
                    <input type="text" value="${escapeHtml(normalized.line1)}" placeholder="場 4, 5, 6, 7" oninput="updateCourtSlotEntry('${rowDate}', '${slotKey}', ${index}, 'line1', this.value)">
                </div>
                <div class="court-edit-field">
                    <label>第二行</label>
                    <input type="text" value="${escapeHtml(normalized.line2)}" placeholder="預約系所或紀錄" oninput="updateCourtSlotEntry('${rowDate}', '${slotKey}', ${index}, 'line2', this.value)">
                </div>
            </div>
        `;
    }).join('');

    return `
        <td class="${getCourtCellClass(slotList)} court-edit-cell">
            <div class="court-edit-slot-list">
                ${editorRows}
            </div>
            <div class="court-edit-actions">
                <button class="court-btn court-btn--ghost court-btn--sm" type="button" onclick="addCourtSlotEntry('${rowDate}', '${slotKey}')">+ 新增場</button>
            </div>
        </td>
    `;
}

async function downloadCourtTableAsPng(monthId) {
    const target = document.querySelector(`.court-dashboard-container[data-court-month="${monthId}"]`);
    if (!target) return;

    if (typeof html2canvas !== 'function') {
        showToast('下載為 PNG 需要載入 html2canvas。', 'error');
        return;
    }

    try {
        const canvas = await captureFixedSizePngCanvas(target, {
            width: 1000,
            backgroundColor: null,
        });

        const link = document.createElement('a');
        link.href = canvas.toDataURL('image/png');
        link.download = `court-status-${monthId}.png`;
        link.click();
    } catch (error) {
        console.error('Failed to export court table as PNG', error);
        showToast('匯出 PNG 失敗，請再試一次。', 'error');
    }
}

async function captureFixedSizePngCanvas(target, options = {}) {
    if (!target || typeof html2canvas !== 'function') {
        throw new Error('html2canvas is not available');
    }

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
        return await html2canvas(clone, {
            backgroundColor,
            scale: 2,
            useCORS: true,
            width: exportWidth,
            windowWidth: exportWidth,
            scrollX: 0,
            scrollY: 0,
        });
    } finally {
        cloneWrapper.remove();
    }
}

async function downloadPracticeMenuBoardAsPng() {
    const target = document.querySelector('[data-practice-menu-export="true"]');
    if (!target) return;

    if (typeof html2canvas !== 'function') {
        showToast('截圖功能尚未載入完成。', 'error');
        return;
    }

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
        showToast('匯出 PNG 失敗，請再試一次。', 'error');
    }
}

async function executeScraper(buttonEl) {
    const startEl = document.getElementById('config-start');
    const endEl = document.getElementById('config-end');
    const ignoreEl = document.getElementById('config-ignore-res');
    const swapInEl = document.getElementById('config-swap-in');
    const swapOutEl = document.getElementById('config-swap-out');

    const startDate = startEl ? startEl.value : '';
    const endDate = endEl ? endEl.value : '';
    const ignoreRes = ignoreEl ? ignoreEl.checked : false;
    const monthId = startDate ? startDate.substring(0, 7) : '';

    const swapInRaw = swapInEl ? swapInEl.value : '';
    const swapOutRaw = swapOutEl ? swapOutEl.value : '';
    const swapIn = swapInRaw ? swapInRaw.split(',').map(s => s.trim()) : [];
    const swapOut = swapOutRaw ? swapOutRaw.split(',').map(s => s.trim()) : [];

    if (!startDate || !endDate) {
        showToast('\u8acb\u5148\u8a2d\u5b9a\u958b\u59cb\u8207\u7d50\u675f\u65e5\u671f\u3002', 'error');
        return;
    }

    if (!(await uiConfirm(`同步 ${startDate} 到 ${endDate} 的場地？會從台大場地系統抓最新的中籤結果，大約要一分鐘。`, { ok: '開始同步' }))) return;

    await withButtonLoading(buttonEl, '\u722c\u53d6\u4e2d', async () => {
        try {
            const response = await fetch('/api/trigger_scrape', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    month_id: monthId,
                    start_date: startDate,
                    end_date: endDate,
                    ignore_reservation: ignoreRes,
                    swap_in: swapIn,
                    swap_out: swapOut
                })
            });

            await response.json();
            await pollScrapeStatus(monthId);
        } catch (error) {
            console.error('Error triggering scraper', error);
            showToast('同步失敗，請稍後再試。', 'error');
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

function scrapeThisMonth() {
    fillScrapeDateRange(0);
}

function scrapeNextMonth() {
    fillScrapeDateRange(1);
}
