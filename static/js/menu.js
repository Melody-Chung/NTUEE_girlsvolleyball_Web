
const menuState = {
    rows: [],
    editingId: null,
    editorOpen: false,
    practiceMenu: {
        first_half: [],
        second_half: [],
        weekdays: [],
        updated_at: ''
    },
    generatedRows: [],
    matchingRows: [],
    filters: {
        focuses: [],
        complexities: [],
        fatigue_levels: [],
        difficulty_levels: []
    }
};

const DEFAULT_MENU_AUTO_EXCLUDES = ['體能'];

const PRACTICE_WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'];

function readMenuAutoExcludeItems() {
    return [...DEFAULT_MENU_AUTO_EXCLUDES];
}

function rowMatchesMenuExcludeItems(row, excludeItems) {
    if (!excludeItems.length) return false;
    const haystack = [
        row.name,
        ...(row.focuses || []),
        ...(row.complexities || []),
        ...(row.fatigue_levels || []),
        ...(row.difficulty_levels || [])
    ].join(' ').toLowerCase();
    return excludeItems.some((item) => haystack.includes(String(item).toLowerCase()));
}

function createMenuCheckboxMarkup(name, value, label, checked = false) {
    return `
        <label class="custom-checkbox menu-checkbox">
            <input type="checkbox" name="${name}" value="${escapeHtml(value)}" ${checked ? 'checked' : ''}>
            <span>${escapeHtml(label)}</span>
        </label>
    `;
}

function renderMenuFilterOptions(filters) {
    const focusGrid = document.getElementById('menu-focus-grid');
    const complexityGrid = document.getElementById('menu-complexity-grid');
    const fatigueGrid = document.getElementById('menu-fatigue-grid');
    const difficultyGrid = document.getElementById('menu-difficulty-grid');

    if (focusGrid) {
        focusGrid.innerHTML = filters.focuses.map((value) => createMenuCheckboxMarkup('menu-focus', value, value)).join('');
    }
    if (complexityGrid) {
        complexityGrid.innerHTML = filters.complexities.map((value) => createMenuCheckboxMarkup('menu-complexity', value, value)).join('');
    }
    if (fatigueGrid) {
        fatigueGrid.innerHTML = filters.fatigue_levels.map((value) => createMenuCheckboxMarkup('menu-fatigue', value, value)).join('');
    }
    if (difficultyGrid) {
        difficultyGrid.innerHTML = filters.difficulty_levels.map((value) => createMenuCheckboxMarkup('menu-difficulty', value, value)).join('');
    }
}

function setMenuFilterChecked(name, checked) {
    document.querySelectorAll(`input[name="${name}"]`).forEach((input) => {
        input.checked = checked;
    });
    syncCustomCheckboxState();
}

function selectAllMenuFilters() {
    setMenuFilterChecked('menu-focus', true);
    setMenuFilterChecked('menu-complexity', true);
    setMenuFilterChecked('menu-fatigue', true);
    setMenuFilterChecked('menu-difficulty', true);
    generateMenu();
}

function initMenuFilterAutoRefresh() {
    ['menu-players', 'menu-court-mode', 'menu-plan-size'].forEach((id) => {
        const element = document.getElementById(id);
        if (element) {
            element.addEventListener('change', generateMenu);
            element.addEventListener('input', generateMenu);
        }
    });
    ['menu-focus-grid', 'menu-complexity-grid', 'menu-fatigue-grid', 'menu-difficulty-grid'].forEach((id) => {
        const container = document.getElementById(id);
        if (container) {
            container.addEventListener('change', generateMenu);
        }
    });
}

function getCheckedMenuValues(name) {
    return Array.from(document.querySelectorAll(`input[name="${name}"]:checked`)).map((input) => input.value);
}

function getMenuFiltersFromUI() {
    const playersInput = document.getElementById('menu-players');
    const courtModeInput = document.getElementById('menu-court-mode');
    const planSizeInput = document.getElementById('menu-plan-size');

    return {
        maxPlayers: Math.max(1, Number.parseInt(playersInput?.value || '0', 10) || 0),
        courtMode: courtModeInput?.value || '',
        planSize: Math.max(1, Number.parseInt(planSizeInput?.value || '5', 10) || 5),
        focuses: getCheckedMenuValues('menu-focus'),
        complexities: getCheckedMenuValues('menu-complexity'),
        fatigueLevels: getCheckedMenuValues('menu-fatigue'),
        difficultyLevels: getCheckedMenuValues('menu-difficulty')
    };
}

function intersects(values, selected) {
    if (!selected || selected.length === 0) return true;
    return values.some((item) => selected.includes(item));
}

function getFilteredMenuRows() {
    const filters = getMenuFiltersFromUI();
    return menuState.rows.filter((row) => {
        if (filters.maxPlayers && row.people_count && row.people_count > filters.maxPlayers) return false;
        if (filters.courtMode && !row.court_modes.includes(filters.courtMode)) return false;
        if (!intersects(row.focuses, filters.focuses)) return false;
        if (!intersects(row.complexities, filters.complexities)) return false;
        if (!intersects(row.fatigue_levels, filters.fatigueLevels)) return false;
        if (!intersects(row.difficulty_levels, filters.difficultyLevels)) return false;
        return true;
    });
}

function scoreMenuRow(row, filters) {
    let score = 0;
    score += row.focuses.filter((item) => filters.focuses.includes(item)).length * 5;
    score += row.complexities.filter((item) => filters.complexities.includes(item)).length * 2;
    score += row.fatigue_levels.filter((item) => filters.fatigueLevels.includes(item)).length * 2;
    score += row.difficulty_levels.filter((item) => filters.difficultyLevels.includes(item)).length * 2;
    if (filters.maxPlayers && row.people_count) {
        score += Math.max(0, 4 - Math.abs(filters.maxPlayers - row.people_count));
    }
    if (filters.courtMode && row.court_modes.includes(filters.courtMode)) {
        score += 2;
    }
    return score;
}

function pickRecommendedMenuRows(rows, filters) {
    const sortedRows = [...rows].sort((a, b) => {
        const scoreDiff = scoreMenuRow(b, filters) - scoreMenuRow(a, filters);
        if (scoreDiff !== 0) return scoreDiff;
        return sortMenuRows([a, b])[0] === a ? -1 : 1;
    });
    return sortedRows.slice(0, filters.planSize);
}

function shuffleMenuRows(rows) {
    const shuffled = [...rows];
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
    }
    return shuffled;
}

function getAutoMenuCount(inputId, fallbackValue) {
    const value = Number.parseInt(document.getElementById(inputId)?.value || '', 10);
    if (!Number.isFinite(value)) return fallbackValue;
    return Math.max(0, Math.min(12, value));
}

function rowMatchesSelectedValues(rowValues, selectedValues) {
    if (!selectedValues.length) return true;
    return (rowValues || []).some((item) => selectedValues.includes(item));
}

function scoreAutoMenuCandidate(row, filters, targetCourtMode) {
    let score = 0;
    const focusMatches = row.focuses.filter((item) => filters.focuses.includes(item)).length;
    const complexityMatches = row.complexities.filter((item) => filters.complexities.includes(item)).length;
    const fatigueMatches = row.fatigue_levels.filter((item) => filters.fatigueLevels.includes(item)).length;
    const difficultyMatches = row.difficulty_levels.filter((item) => filters.difficultyLevels.includes(item)).length;

    if (row.court_modes.includes(targetCourtMode)) score += 80;
    if (filters.maxPlayers && row.people_count) score += Math.max(0, 18 - Math.abs(filters.maxPlayers - row.people_count) * 3);
    score += focusMatches * 12;
    score += complexityMatches * 18;
    score += fatigueMatches * 18;
    score += difficultyMatches * 18;
    if (filters.complexities.length && complexityMatches === 0) score -= 14;
    if (filters.fatigueLevels.length && fatigueMatches === 0) score -= 14;
    if (filters.difficultyLevels.length && difficultyMatches === 0) score -= 14;
    if (filters.focuses.length && focusMatches === 0) score -= 6;
    return score;
}

function selectAutoMenuRows(targetCount, targetCourtMode, filters, usedIds = new Set()) {
    if (targetCount <= 0) return [];
    const excludeItems = readMenuAutoExcludeItems();

    const baseRows = menuState.rows.filter((row) => {
        if (usedIds.has(row.id)) return false;
        if (filters.maxPlayers && row.people_count && row.people_count > filters.maxPlayers) return false;
        if (!row.court_modes.includes(targetCourtMode)) return false;
        if (rowMatchesMenuExcludeItems(row, excludeItems)) return false;
        return true;
    });

    const strictRows = baseRows.filter((row) => {
        if (!rowMatchesSelectedValues(row.focuses, filters.focuses)) return false;
        if (!rowMatchesSelectedValues(row.complexities, filters.complexities)) return false;
        if (!rowMatchesSelectedValues(row.fatigue_levels, filters.fatigueLevels)) return false;
        if (!rowMatchesSelectedValues(row.difficulty_levels, filters.difficultyLevels)) return false;
        return true;
    });

    const selected = shuffleMenuRows(strictRows).slice(0, targetCount);
    if (selected.length >= targetCount) return selected;

    const selectedIds = new Set(selected.map((row) => row.id));
    const fallbackRows = baseRows
        .filter((row) => !selectedIds.has(row.id))
        .map((row) => ({ row, score: scoreAutoMenuCandidate(row, filters, targetCourtMode) }))
        .sort((a, b) => b.score - a.score);

    while (selected.length < targetCount && fallbackRows.length) {
        const bestScore = fallbackRows[0].score;
        const bestGroup = fallbackRows.filter((item) => item.score === bestScore);
        const shuffledGroup = shuffleMenuRows(bestGroup);
        const picked = shuffledGroup[0];
        if (!picked) break;
        selected.push(picked.row);
        const removeId = picked.row.id;
        for (let index = fallbackRows.length - 1; index >= 0; index -= 1) {
            if (fallbackRows[index].row.id === removeId) {
                fallbackRows.splice(index, 1);
            }
        }
    }

    return selected;
}

async function autoGeneratePracticeMenu() {
    if (currentRole() !== 'captain') return;
    if (!menuState.rows.length) {
        showToast('項目庫是空的，請先匯入或新增項目。', 'error');
        return;
    }

    const nextPractice = getNextPracticeInfo();
    if (!nextPractice.date) {
        showToast('近期沒有排練球，請先在首頁的練球日曆排練球日。', 'error');
        return;
    }

    const firstCount = getAutoMenuCount('menu-auto-first-count', 3);
    const secondCount = getAutoMenuCount('menu-auto-second-count', 3);
    if (firstCount === 0 && secondCount === 0) {
        showToast('前半或後半至少要排 1 項。', 'error');
        return;
    }

    const filters = getMenuFiltersFromUI();
    const courtSummary = getPracticeCourtSummary(nextPractice.date);
    const firstMode = courtSummary[0]?.hasCourt ? '有場' : '沒場';
    const secondMode = courtSummary[courtSummary.length - 1]?.hasCourt ? '有場' : '沒場';
    const usedIds = new Set();
    const firstRows = selectAutoMenuRows(firstCount, firstMode, filters, usedIds);
    firstRows.forEach((row) => usedIds.add(row.id));
    const secondRows = selectAutoMenuRows(secondCount, secondMode, filters, usedIds);

    menuState.practiceMenu.first_half = firstRows.map((row) => ({
        source_type: 'auto',
        source_id: row.id || null,
        name: row.name || '未命名訓練'
    }));
    menuState.practiceMenu.second_half = secondRows.map((row) => ({
        source_type: 'auto',
        source_id: row.id || null,
        name: row.name || '未命名訓練'
    }));

    renderPracticeMenuBoard();
    await savePracticeMenu();

    const fixedExcludeLabel = readMenuAutoExcludeItems().join('、');
    if (firstRows.length < firstCount || secondRows.length < secondCount) {
        showToast(`已自動排好，但項目庫不夠：前半 ${firstRows.length}/${firstCount}、後半 ${secondRows.length}/${secondCount}（${firstMode}／${secondMode}，排除${fixedExcludeLabel}）。`, 'info', 7000);
        return;
    }
    showToast(`已自動排好：前半${firstMode}、後半${secondMode}，排除${fixedExcludeLabel}。可以再拖曳調整。`, 'success', 5000);
}

function getMenuCourtRank(courtModes) {
    const values = new Set(courtModes || []);
    if (values.has('有場') && !values.has('沒場')) return 0;
    if (values.has('有場') && values.has('沒場')) return 1;
    if (values.has('沒場')) return 2;
    return 3;
}

function getMenuDifficultyRank(difficultyLevels) {
    const rankMap = { '簡單': 0, '普通': 1, '困難': 2 };
    const ranks = (difficultyLevels || []).map((item) => rankMap[item]).filter((item) => Number.isFinite(item));
    return ranks.length ? Math.min(...ranks) : 99;
}

function sortMenuRows(rows) {
    return [...rows].sort((a, b) => {
        const courtDiff = getMenuCourtRank(a.court_modes) - getMenuCourtRank(b.court_modes);
        if (courtDiff !== 0) return courtDiff;
        const peopleDiff = (a.people_count || 999) - (b.people_count || 999);
        if (peopleDiff !== 0) return peopleDiff;
        const difficultyDiff = getMenuDifficultyRank(a.difficulty_levels) - getMenuDifficultyRank(b.difficulty_levels);
        if (difficultyDiff !== 0) return difficultyDiff;
        return String(a.name || '').localeCompare(String(b.name || ''));
    });
}

function formatPracticeCourtLabel(slotData) {
    // synced results hold a list per slot (we can win several courts at once)
    const names = normalizeCourtSlotList(slotData).map((slot) => slot.line1.replace(/\s+/g, '')).filter(Boolean);
    return [...new Set(names)].join('、') || '沒場';
}

function getPracticeCourtSummary(dateValue) {
    const normalizedDate = normalizeCourtDateValue(dateValue);
    if (!normalizedDate) {
        return configSlots().map((slot) => ({ key: slot.key, label: slot.label, value: '沒場', hasCourt: false }));
    }

    const monthId = normalizedDate.slice(0, 7);
    const monthRows = getCourtRowsForMonth(monthId, false);
    const targetRow = monthRows.find((row) => normalizeCourtDateValue(row.date) === normalizedDate);
    return configSlots().map((slot) => {
        const value = formatPracticeCourtLabel(targetRow?.[slot.key]);
        return { key: slot.key, label: slot.label, value, hasCourt: value !== '沒場' };
    });
}

function generateMenu() {
    const filters = getMenuFiltersFromUI();
    const filteredRows = getFilteredMenuRows();
    const recommendedRows = pickRecommendedMenuRows(filteredRows, filters);
    menuState.matchingRows = filteredRows;
    menuState.generatedRows = recommendedRows;
    renderPlanSources();
}

function showAllMenuMatches() {
    const filteredRows = getFilteredMenuRows();
    menuState.matchingRows = filteredRows;
    renderPlanSources();
}

function resetMenuFilters() {
    const playersInput = document.getElementById('menu-players');
    const courtModeInput = document.getElementById('menu-court-mode');
    const planSizeInput = document.getElementById('menu-plan-size');

    if (playersInput) playersInput.value = 6;
    if (courtModeInput) courtModeInput.value = '';
    if (planSizeInput) planSizeInput.value = 5;

    document.querySelectorAll('#menu input[type="checkbox"]').forEach((input) => {
        input.checked = false;
    });

    generateMenu();
}

function toggleMenuEditor(forceState) {
    const nextState = typeof forceState === 'boolean' ? forceState : !menuState.editorOpen;
    menuState.editorOpen = nextState;
    const panel = document.getElementById('menu-editor-panel');
    const icon = document.getElementById('menu-editor-toggle-icon');
    if (panel) panel.style.display = nextState ? 'block' : 'none';
    if (icon) icon.textContent = nextState ? '▴' : '▾';
}

function getTeamResourceKind(url) {
    const normalized = String(url || '').toLowerCase();
    if (normalized.includes('notion.so') || normalized.includes('notion.site')) {
        return { label: 'Notion', icon: 'fas fa-book-open', accentClass: 'resource-preview--notion' };
    }
    if (normalized.includes('/forms/') || normalized.includes('forms.gle/')) {
        return { label: 'Google 表單', icon: 'fas fa-clipboard-list', accentClass: 'resource-preview--file' };
    }
    if (normalized.includes('/spreadsheets/')) {
        return { label: 'Google 試算表', icon: 'fas fa-table', accentClass: 'resource-preview--sheet' };
    }
    if (normalized.includes('/document/')) {
        return { label: 'Google 文件', icon: 'fas fa-file-alt', accentClass: 'resource-preview--doc' };
    }
    return { label: '外部連結', icon: 'fas fa-link', accentClass: 'resource-preview--file' };
}

function renderTeamResourceCard(item, sectionId) {
    const resourceKind = getTeamResourceKind(item.url);
    const title = item.title && item.title.trim() ? item.title.trim() : resourceKind.label;
    return `
        <div class="video-card">
            ${isCaptainRole() ? `<button class="delete-btn" onclick="deleteTeamResourceItem('${item.id}', '${sectionId}')">刪除</button>` : ''}
            <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration: none; color: inherit;">
                <div class="video-preview resource-preview ${resourceKind.accentClass}">
                    <i class="${resourceKind.icon}"></i>
                    <span>${resourceKind.label}</span>
                </div>
                <div class="video-info">
                    <h5>${escapeHtml(title)}</h5>
                    <p>${escapeHtml(item.url.length > 60 ? `${item.url.slice(0, 60)}...` : item.url)}</p>
                </div>
            </a>
        </div>
    `;
}

function menuValuesToText(values) {
    return (values || []).join(', ');
}

function fillMenuEditor(row) {
    menuState.editingId = row?.id || null;
    const setValue = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.value = value ?? '';
    };
    setValue('menu-edit-id', row?.id || '');
    setValue('menu-edit-name', row?.name || '');
    setValue('menu-edit-players', row?.people_count || 2);
    setValue('menu-edit-focuses', menuValuesToText(row?.focuses));
    setValue('menu-edit-court-modes', menuValuesToText(row?.court_modes));
    setValue('menu-edit-complexities', menuValuesToText(row?.complexities));
    setValue('menu-edit-fatigue', menuValuesToText(row?.fatigue_levels));
    setValue('menu-edit-difficulty', menuValuesToText(row?.difficulty_levels));
}

function resetMenuEditor() {
    fillMenuEditor(null);
}

function startCreateMenuItem() {
    resetMenuEditor();
    const nameInput = document.getElementById('menu-edit-name');
    if (nameInput) nameInput.focus();
}

function renderMenuEditorList() {
    const list = document.getElementById('menu-editor-list');
    if (!list) return;
    if (!menuState.rows.length) {
        list.innerHTML = '<div class="menu-empty-state" style="margin-top:0;">目前沒有訓練。</div>';
        return;
    }
    list.innerHTML = sortMenuRows(menuState.rows).map((row) => `
        <button type="button" class="menu-editor-item ${menuState.editingId === row.id ? 'active' : ''}" onclick="fillMenuEditorById(${row.id})">
            <strong>${escapeHtml(row.name)}</strong>
            <span>${escapeHtml((row.court_modes || []).join(' / ') || '-')} &middot; ${escapeHtml(String(row.people_count || '-'))} 人 &middot; ${escapeHtml((row.difficulty_levels || []).join(' / ') || '-')}</span>
        </button>
    `).join('');
}

function fillMenuEditorById(itemId) {
    const row = menuState.rows.find((item) => item.id === itemId);
    if (!row) return;
    fillMenuEditor(row);
    renderMenuEditorList();
}

function collectMenuEditorPayload() {
    return {
        name: document.getElementById('menu-edit-name')?.value || '',
        people_count: document.getElementById('menu-edit-players')?.value || 0,
        focuses: document.getElementById('menu-edit-focuses')?.value || '',
        court_modes: document.getElementById('menu-edit-court-modes')?.value || '',
        complexities: document.getElementById('menu-edit-complexities')?.value || '',
        fatigue_levels: document.getElementById('menu-edit-fatigue')?.value || '',
        difficulty_levels: document.getElementById('menu-edit-difficulty')?.value || ''
    };
}

function ensureMenuEditorActionsPlacement() {
    const actionRow = document.querySelector('#menu-editor-panel .menu-editor-actions');
    const layout = document.querySelector('#menu-editor-panel .menu-editor-layout');
    if (!actionRow || !layout) return;
    if (actionRow.nextElementSibling !== layout) {
        layout.parentElement.insertBefore(actionRow, layout);
    }
}

function setMenuImportStatus(message, type = '') {
    const status = document.getElementById('menu-import-status');
    if (!status) return;
    status.textContent = message || '';
    status.classList.remove('is-error', 'is-success');
    if (type === 'error') status.classList.add('is-error');
    if (type === 'success') status.classList.add('is-success');
}

async function importMenuCsv() {
    const fileInput = document.getElementById('menu-import-file');
    const replaceInput = document.getElementById('menu-import-replace');
    const file = fileInput?.files?.[0];

    if (!file) {
        setMenuImportStatus('請先選擇 CSV 檔案。', 'error');
        return;
    }

    const formData = new FormData();
    formData.append('file', file);
    formData.append('replace', replaceInput?.checked ? 'true' : 'false');

    setMenuImportStatus('CSV 匯入中...');

    try {
        const response = await fetch('/api/menu_data/import', {
            method: 'POST',
            body: formData
        });
        const data = await response.json();
        if (!response.ok) {
            setMenuImportStatus(data.error || 'CSV 匯入失敗。', 'error');
            return;
        }

        if (fileInput) fileInput.value = '';
        if (replaceInput) replaceInput.checked = false;
        resetMenuEditor();
        await refreshMenuData(false);
        generateMenu();
        setMenuImportStatus(`已從 ${data.filename || 'CSV'} 匯入 ${data.count || 0} 筆菜單。`, 'success');
    } catch (error) {
        console.error('Failed to import menu CSV', error);
        setMenuImportStatus('CSV 匯入失敗。', 'error');
    }
}

async function refreshMenuData(preserveEditor = true) {
    const response = await fetch('/api/menu_data');
    const data = await response.json();
    menuState.rows = Array.isArray(data.rows) ? data.rows : [];
    menuState.filters = data.filters || menuState.filters;
    renderMenuFilterOptions(menuState.filters);
    renderMenuEditorList();
    if (preserveEditor && menuState.editingId) {
        const current = menuState.rows.find((item) => item.id === menuState.editingId);
        if (current) fillMenuEditor(current);
        else resetMenuEditor();
    }
    return data;
}

async function saveMenuItem() {
    const payload = collectMenuEditorPayload();
    const itemId = document.getElementById('menu-edit-id')?.value;
    const method = itemId ? 'PUT' : 'POST';
    const url = itemId ? `/api/menu_data/${itemId}` : '/api/menu_data';

    try {
        const response = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) {
            showToast(data.error || '儲存菜單失敗。', 'error');
            return;
        }
        menuState.editingId = data.item?.id || null;
        await refreshMenuData(true);
        generateMenu();
    } catch (error) {
        console.error('Failed to save menu item', error);
        showToast('儲存菜單失敗。', 'error');
    }
}

async function deleteMenuItem() {
    const itemId = document.getElementById('menu-edit-id')?.value;
    if (!itemId) {
        showToast('請先選擇要刪除的菜單。', 'error');
        return;
    }
    if (!(await uiConfirm('刪除這個項目？之後排菜單就選不到它。'))) return;

    try {
        const response = await fetch(`/api/menu_data/${itemId}`, { method: 'DELETE' });
        const data = await response.json();
        if (!response.ok) {
            showToast(data.error || '刪除菜單失敗。', 'error');
            return;
        }
        resetMenuEditor();
        await refreshMenuData(false);
        generateMenu();
    } catch (error) {
        console.error('Failed to delete menu item', error);
        showToast('刪除菜單失敗。', 'error');
    }
}

let trainingMenuInitialized = false;

async function ensureTrainingMenu() {
    if (trainingMenuInitialized) {
        await loadPracticeMenu();
        return;
    }
    trainingMenuInitialized = true;
    await initTrainingMenu();
}

async function initTrainingMenu() {
    const resultContainer = document.getElementById('menu-result');
    await loadPracticeMenu();
    ensureMenuEditorActionsPlacement();
    if (resultContainer) {
        resultContainer.innerHTML = '<div class="menu-empty-state">菜單資料庫載入中...</div>';
    }

    try {
        const data = await refreshMenuData(false);
        resetMenuEditor();
        toggleMenuEditor(false);
        initMenuFilterAutoRefresh();

        if (!menuState.rows.length && resultContainer) {
            resultContainer.innerHTML = '<div class="menu-empty-state">找不到菜單資料庫，請先匯入 CSV。</div>';
            return;
        }

        generateMenu();
    } catch (error) {
        console.error('Failed to load training menu', error);
        if (resultContainer) {
            resultContainer.innerHTML = '<div class="menu-empty-state">菜單資料庫載入失敗。</div>';
        }
    }
}
