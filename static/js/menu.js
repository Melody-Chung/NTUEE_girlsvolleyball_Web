window.addEventListener('load', initPracticeWeekdayListeners);
window.addEventListener('load', initPracticeMenuTouchDrag);

const menuState = {
    rows: [],
    editingId: null,
    editorOpen: false,
    builderOpen: true,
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

let menuBuilderDragOpenTimer = null;
const PRACTICE_MENU_TOUCH_HOLD_MS = 240;
const PRACTICE_MENU_TOUCH_MOVE_TOLERANCE = 12;
const DEFAULT_MENU_AUTO_EXCLUDES = ['體能'];
const practiceMenuTouchDrag = {
    pointerId: null,
    holdTimer: null,
    dragging: false,
    payload: null,
    sourceElement: null,
    activeZone: null,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    suppressClickUntil: 0
};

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
        alert('目前沒有可用的菜單資料庫。');
        return;
    }

    const nextPractice = getNextPracticeInfo(menuState.practiceMenu.weekdays || []);
    if (!nextPractice.date) {
        alert('請先設定本週練球星期，才能自動生成菜單。');
        return;
    }

    const firstCount = getAutoMenuCount('menu-auto-first-count', 3);
    const secondCount = getAutoMenuCount('menu-auto-second-count', 3);
    if (firstCount === 0 && secondCount === 0) {
        alert('請至少設定一個上半或下半菜單數量。');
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

    await savePracticeMenu();
    await loadPracticeMenu();

    const fixedExcludeLabel = readMenuAutoExcludeItems().join('、');
    if (firstRows.length < firstCount || secondRows.length < secondCount) {
        alert(`已自動生成菜單。上半套用 ${firstMode} 並排除 ${fixedExcludeLabel}，實際 ${firstRows.length}/${firstCount}；下半套用 ${secondMode} 並排除 ${fixedExcludeLabel}，實際 ${secondRows.length}/${secondCount}。系統已優先使用完全符合的菜單，並從最接近條件的候選補齊，若資料庫不足則會少於設定數量。`);
        return;
    }

    alert(`已自動生成菜單。上半套用 ${firstMode}、下半套用 ${secondMode}，並固定排除 ${fixedExcludeLabel}。`);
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

function createPracticeMenuSourceItem(row, sourceLabel, sourceType) {
    const encodedName = encodeURIComponent(row.name || '');
    const isCaptain = currentRole() === 'captain';
    return `
        <article class="menu-source-item" draggable="true" data-practice-drag-kind="source" data-source-type="${escapeHtml(sourceType)}" data-source-id="${Number(row.id || 0)}" data-source-name="${encodedName}" ondragstart="handlePracticeMenuDragStart(event, '${escapeHtml(sourceType)}', ${Number(row.id || 0)}, decodeURIComponent('${encodedName}'))" ondragend="handlePracticeMenuDragEnd()">
            <div class="menu-source-item__main">
                <div class="menu-source-item__title">${escapeHtml(row.name)}</div>
                <div class="menu-source-item__meta">${escapeHtml((row.court_modes || []).join(' / ') || '-')} &middot; ${escapeHtml(String(row.people_count || '-'))} 人 &middot; ${escapeHtml((row.difficulty_levels || []).join(' / ') || '-')}</div>
            </div>
            <div class="menu-source-item__actions">
                <span class="menu-source-item__badge">${escapeHtml(sourceLabel)}</span>
                ${isCaptain ? `<button type="button" class="court-btn" onclick="addPracticeMenuItem('${sourceType}', ${Number(row.id || 0)}, decodeURIComponent('${encodedName}'), 'first_half')">+ 上半</button>` : ''}
                ${isCaptain ? `<button type="button" class="court-btn" onclick="addPracticeMenuItem('${sourceType}', ${Number(row.id || 0)}, decodeURIComponent('${encodedName}'), 'second_half')">+ 下半</button>` : ''}
            </div>
        </article>
    `;
}

function renderPlanSources() {
    const resultContainer = document.getElementById('menu-result');
    if (!resultContainer) return;
    const isCaptain = currentRole() === 'captain';

    if (!menuState.rows.length) {
        resultContainer.innerHTML = '<div class="menu-empty-state">找不到菜單資料庫，請確認 CSV 已成功匯入。</div>';
        return;
    }

    const generated = menuState.generatedRows || [];
    const matching = menuState.matchingRows || [];
    if (!generated.length && !matching.length) {
        resultContainer.innerHTML = '<div class="menu-empty-state">請先產生菜單或顯示符合項目，再拖曳到下方編排區。</div>';
        return;
    }

    resultContainer.innerHTML = `
        ${generated.length ? `
            <div class="menu-result-summary">
                <div>
                    <h4>系統建議菜單</h4>
                    ${isCaptain ? `<p>${escapeHtml(String(generated.length))} 個項目可拖曳</p>` : ''}
                </div>
            </div>
            <div class="menu-source-grid">
                ${generated.map((row) => createPracticeMenuSourceItem(row, '建議', 'generated')).join('')}
            </div>
        ` : ''}
        ${matching.length ? `
            <div class="menu-result-summary" style="margin-top:18px;">
                <div>
                    <h4>符合條件項目</h4>
                    ${isCaptain ? `<p>${escapeHtml(String(matching.length))} 個項目可拖曳</p>` : ''}
                </div>
            </div>
            <div class="menu-source-grid">
                ${matching.map((row) => createPracticeMenuSourceItem(row, '符合', 'match')).join('')}
            </div>
        ` : ''}
    `;
}

function createPracticeMenuBoardItem(item, halfKey, index) {
    const isCaptain = currentRole() === 'captain';
    return `
        <div class="practice-menu-item practice-menu-board__item" ${isCaptain ? `draggable="true" data-half-key="${halfKey}" data-index="${index}" ondragstart="handlePracticeMenuExistingDragStart(event, '${halfKey}', ${index})" ondragend="handlePracticeMenuDragEnd()"` : ''}>
            <span>${escapeHtml(item.name || '未命名訓練')}</span>
            ${isCaptain ? `<button type="button" class="practice-menu-item__remove" onclick="removePracticeMenuItem('${halfKey}', ${index})">&times;</button>` : ''}
        </div>
    `;
}

function getNextPracticeInfo(weekdays) {
    const normalized = (weekdays || []).map((value) => Number(value)).filter((value) => Number.isInteger(value) && value >= 0 && value <= 6);
    if (!normalized.length) return { date: '', weekday: '' };
    const today = new Date();
    const currentDay = today.getDay();
    let bestOffset = null;
    let bestDay = null;
    normalized.forEach((day) => {
        let offset = (day - currentDay + 7) % 7;
        if (bestOffset === null || offset < bestOffset) {
            bestOffset = offset;
            bestDay = day;
        }
    });
    const nextDate = new Date(today);
    nextDate.setDate(today.getDate() + (bestOffset || 0));
    const yyyy = nextDate.getFullYear();
    const mm = String(nextDate.getMonth() + 1).padStart(2, '0');
    const dd = String(nextDate.getDate()).padStart(2, '0');
    return {
        date: `${yyyy}-${mm}-${dd}`,
        weekday: Number.isInteger(bestDay) ? PRACTICE_WEEKDAY_NAMES[bestDay] : ''
    };
}

function formatPracticeCourtLabel(slotData) {
    const label = String(slotData?.line1 || '').replace(/\s+/g, '').trim();
    return label || '沒場';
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

function renderPracticeWeekdayControls(weekdays) {
    const isCaptain = currentRole() === 'captain';
    if (!isCaptain) return '';
    const selected = new Set((weekdays || []).map((value) => Number(value)));
    const nextPractice = getNextPracticeInfo([...selected]);
    const labels = [...selected].sort((a, b) => a - b).map((value) => PRACTICE_WEEKDAY_NAMES[value]).join(', ');
    const controls = PRACTICE_WEEKDAY_NAMES.map((label, index) => `
        <label class="court-weekday-option ${isCaptain ? '' : 'menu-weekday-option--readonly'}">
            <input type="checkbox" data-practice-weekday="${index}" ${selected.has(index) ? 'checked' : ''} ${isCaptain ? '' : 'disabled'}>
            ${label}
        </label>
    `).join('');
    return `
        <div class="practice-menu-board__controls">
            <div class="court-weekday-filter practice-weekday-filter">
                <span class="court-weekday-filter__label">星期</span>
                ${controls}
            </div>
        </div>
    `;
}

function renderPracticeWeekdayCard() {
    const container = document.getElementById('menu-practice-weekdays');
    if (!container) return;
    container.innerHTML = renderPracticeWeekdayControls(menuState.practiceMenu.weekdays || []);
}

function renderPracticeMenuBoard() {
    const container = document.getElementById('menu-practice-board');
    if (!container) return;
    const firstHalf = menuState.practiceMenu.first_half || [];
    const secondHalf = menuState.practiceMenu.second_half || [];
    const updatedAt = menuState.practiceMenu.updated_at || '';
    const weekdays = menuState.practiceMenu.weekdays || [];
    const nextPractice = getNextPracticeInfo(weekdays);
    const titleSuffix = nextPractice.date ? ` ${nextPractice.date.slice(5)}${nextPractice.weekday ? `(${nextPractice.weekday})` : ''}` : '';
    const courtSummary = getPracticeCourtSummary(nextPractice.date);
    const courtBadges = nextPractice.date
        ? `<div class="practice-menu-board__court-badges">${courtSummary.map((item) => `
            <span class="practice-menu-board__court-badge${item.hasCourt ? ' is-booked' : ' is-empty'}">${escapeHtml(item.label)}: ${escapeHtml(item.value)}</span>
        `).join('')}</div>`
        : '';

    container.innerHTML = `
        <div class="practice-menu-board" data-practice-menu-export="true">
            <div class="strategy-panel-header practice-menu-board__summary">
                <div>
                    <div class="practice-menu-board__title-row">
                        <h4 class="strategy-panel-title">本週菜單${escapeHtml(titleSuffix)}</h4>
                        ${courtBadges}
                    </div>
                    <p>${updatedAt ? `更新日期：${escapeHtml(updatedAt)}` : '請在下方編排並發布本週練球菜單。'}</p>
                </div>
                <div class="practice-menu-board__actions">
                    <button type="button" class="court-btn" onclick="downloadPracticeMenuBoardAsPng()">下載 PNG</button>
                </div>
            </div>
            <div class="practice-menu-board__halves">
                <section class="practice-menu-board__half">
                    <div class="practice-menu-board__list practice-menu-drop-zone" data-half-key="first_half" ondragover="handlePracticeMenuDragOver(event)" ondragleave="handlePracticeMenuDragLeave(event)" ondrop="handlePracticeMenuDrop(event, 'first_half')">
                        ${firstHalf.length ? firstHalf.map((item, index) => createPracticeMenuBoardItem(item, 'first_half', index)).join('') : '<div class="menu-empty-state" style="margin-top:0;">目前沒有訓練。</div>'}
                    </div>
                </section>
                <section class="practice-menu-board__half">
                    <div class="practice-menu-board__list practice-menu-drop-zone" data-half-key="second_half" ondragover="handlePracticeMenuDragOver(event)" ondragleave="handlePracticeMenuDragLeave(event)" ondrop="handlePracticeMenuDrop(event, 'second_half')">
                        ${secondHalf.length ? secondHalf.map((item, index) => createPracticeMenuBoardItem(item, 'second_half', index)).join('') : '<div class="menu-empty-state" style="margin-top:0;">目前沒有訓練。</div>'}
                    </div>
                </section>
            </div>
        </div>
    `;
    renderPracticeMenuDropZones();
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

function syncMenuBuilderVisibility() {
    const card = document.getElementById('menu-builder-card');
    const body = document.getElementById('menu-builder-body');
    const toggle = document.getElementById('menu-builder-toggle');
    if (!card || !body || !toggle) return;

    card.classList.toggle('is-open', menuState.builderOpen);
    card.classList.toggle('is-collapsed', !menuState.builderOpen);
    body.style.display = menuState.builderOpen ? 'block' : 'none';
    toggle.setAttribute('aria-expanded', String(menuState.builderOpen));
    toggle.title = menuState.builderOpen ? '\u6536\u5408\u83dc\u55ae\u7de8\u6392' : '\u986f\u793a\u83dc\u55ae\u7de8\u6392';
}

function toggleMenuBuilder(forceState) {
    menuState.builderOpen = typeof forceState === 'boolean' ? forceState : !menuState.builderOpen;
    syncMenuBuilderVisibility();
}

function setMenuBuilderDragState(isDragging) {
    window.clearTimeout(menuBuilderDragOpenTimer);
    const card = document.getElementById('menu-builder-card');
    document.body.classList.toggle('dragging-menu-item', Boolean(isDragging));
    if (!card) return;
    card.classList.toggle('is-dragging', Boolean(isDragging));
}

function clearPracticeMenuTouchHold() {
    window.clearTimeout(practiceMenuTouchDrag.holdTimer);
    practiceMenuTouchDrag.holdTimer = null;
}

function resetPracticeMenuTouchDrag() {
    clearPracticeMenuTouchHold();
    if (practiceMenuTouchDrag.sourceElement) {
        practiceMenuTouchDrag.sourceElement.classList.remove('is-touch-dragging');
    }
    practiceMenuTouchDrag.pointerId = null;
    practiceMenuTouchDrag.dragging = false;
    practiceMenuTouchDrag.payload = null;
    practiceMenuTouchDrag.sourceElement = null;
    practiceMenuTouchDrag.activeZone = null;
}

function getPracticeMenuTouchPayload(target) {
    const sourceItem = target.closest('.menu-source-item');
    if (sourceItem) {
        return {
            payload: {
                drag_kind: 'source',
                source_type: sourceItem.dataset.sourceType || '',
                source_id: Number(sourceItem.dataset.sourceId || 0) || null,
                name: decodeURIComponent(sourceItem.dataset.sourceName || '')
            },
            sourceElement: sourceItem
        };
    }

    const existingItem = target.closest('.menu-drop-zone__item, .practice-menu-board__item');
    if (existingItem) {
        const halfKey = existingItem.dataset.halfKey || '';
        const index = Number(existingItem.dataset.index || -1);
        const item = (menuState.practiceMenu[halfKey] || [])[index];
        if (!item) return null;
        return {
            payload: {
                drag_kind: 'existing',
                from_half: halfKey,
                from_index: index,
                item
            },
            sourceElement: existingItem
        };
    }

    return null;
}

function updatePracticeMenuTouchDropTarget(clientX, clientY) {
    const target = document.elementFromPoint(clientX, clientY);
    const zone = target ? target.closest('.menu-drop-zone, .practice-menu-drop-zone') : null;
    if (!zone) {
        practiceMenuTouchDrag.activeZone = null;
        clearPracticeMenuDropIndicators();
        return;
    }

    practiceMenuTouchDrag.activeZone = zone;
    const insertIndex = getPracticeMenuInsertIndex(zone, clientY);
    updatePracticeMenuDropIndicator(zone, insertIndex);
}

async function performPracticeMenuDropFromPayload(payload, halfKey, zone, clientY) {
    const insertIndex = getPracticeMenuInsertIndex(zone, clientY);
    if (payload.drag_kind === 'existing') {
        const fromHalf = payload.from_half;
        const fromIndex = Number(payload.from_index);
        const sourceItems = [...(menuState.practiceMenu[fromHalf] || [])];
        const [movedItem] = sourceItems.splice(fromIndex, 1);
        if (!movedItem) return;
        const targetItems = fromHalf === halfKey ? sourceItems : [...(menuState.practiceMenu[halfKey] || [])];
        const adjustedIndex = fromHalf === halfKey && fromIndex < insertIndex ? insertIndex - 1 : insertIndex;
        const normalizedIndex = Math.max(0, Math.min(adjustedIndex, targetItems.length));
        targetItems.splice(normalizedIndex, 0, movedItem);
        menuState.practiceMenu[fromHalf] = sourceItems;
        menuState.practiceMenu[halfKey] = targetItems;
        await savePracticeMenu();
        await loadPracticeMenu();
        return;
    }

    const nextItems = [...(menuState.practiceMenu[halfKey] || [])];
    const normalizedIndex = Math.max(0, Math.min(insertIndex, nextItems.length));
    nextItems.splice(normalizedIndex, 0, {
        source_type: payload.source_type,
        source_id: payload.source_id || null,
        name: payload.name || '?芸??蝺?'
    });
    menuState.practiceMenu[halfKey] = nextItems;
    await savePracticeMenu();
    await loadPracticeMenu();
}

function initPracticeMenuTouchDrag() {
    if (!window.PointerEvent) return;

    document.addEventListener('pointerdown', (event) => {
        if (event.pointerType !== 'touch' || !event.isPrimary) return;
        if (event.target.closest('button, input, textarea, select, a, label')) return;

        const match = getPracticeMenuTouchPayload(event.target);
        if (!match) return;

        clearPracticeMenuTouchHold();
        practiceMenuTouchDrag.pointerId = event.pointerId;
        practiceMenuTouchDrag.dragging = false;
        practiceMenuTouchDrag.payload = match.payload;
        practiceMenuTouchDrag.sourceElement = match.sourceElement;
        practiceMenuTouchDrag.activeZone = null;
        practiceMenuTouchDrag.startX = event.clientX;
        practiceMenuTouchDrag.startY = event.clientY;
        practiceMenuTouchDrag.lastX = event.clientX;
        practiceMenuTouchDrag.lastY = event.clientY;
        practiceMenuTouchDrag.holdTimer = window.setTimeout(() => {
            practiceMenuTouchDrag.dragging = true;
            practiceMenuTouchDrag.suppressClickUntil = Date.now() + 400;
            setMenuBuilderDragState(true);
            toggleMenuBuilder(true);
            if (practiceMenuTouchDrag.sourceElement) {
                practiceMenuTouchDrag.sourceElement.classList.add('is-touch-dragging');
            }
            updatePracticeMenuTouchDropTarget(practiceMenuTouchDrag.lastX, practiceMenuTouchDrag.lastY);
        }, PRACTICE_MENU_TOUCH_HOLD_MS);
    }, { passive: true });

    document.addEventListener('pointermove', (event) => {
        if (event.pointerId !== practiceMenuTouchDrag.pointerId) return;

        practiceMenuTouchDrag.lastX = event.clientX;
        practiceMenuTouchDrag.lastY = event.clientY;

        if (!practiceMenuTouchDrag.dragging) {
            const distanceX = Math.abs(event.clientX - practiceMenuTouchDrag.startX);
            const distanceY = Math.abs(event.clientY - practiceMenuTouchDrag.startY);
            if (distanceX > PRACTICE_MENU_TOUCH_MOVE_TOLERANCE || distanceY > PRACTICE_MENU_TOUCH_MOVE_TOLERANCE) {
                resetPracticeMenuTouchDrag();
            }
            return;
        }

        event.preventDefault();
        updatePracticeMenuTouchDropTarget(event.clientX, event.clientY);
    }, { passive: false });

    document.addEventListener('pointerup', async (event) => {
        if (event.pointerId !== practiceMenuTouchDrag.pointerId) return;

        const wasDragging = practiceMenuTouchDrag.dragging;
        const payload = practiceMenuTouchDrag.payload;
        const zone = practiceMenuTouchDrag.activeZone;
        const clientY = practiceMenuTouchDrag.lastY;
        resetPracticeMenuTouchDrag();

        if (!wasDragging || !payload || !zone) {
            handlePracticeMenuDragEnd();
            return;
        }

        const halfKey = zone.dataset.halfKey || '';
        if (!halfKey) {
            handlePracticeMenuDragEnd();
            return;
        }

        try {
            await performPracticeMenuDropFromPayload(payload, halfKey, zone, clientY);
        } catch (error) {
            console.error('Failed to drop practice menu item via touch', error);
        } finally {
            handlePracticeMenuDragEnd();
        }
    }, { passive: false });

    document.addEventListener('pointercancel', (event) => {
        if (event.pointerId !== practiceMenuTouchDrag.pointerId) return;
        resetPracticeMenuTouchDrag();
        handlePracticeMenuDragEnd();
    });

    document.addEventListener('click', (event) => {
        if (Date.now() > practiceMenuTouchDrag.suppressClickUntil) return;
        if (!event.target.closest('.menu-source-item, .menu-drop-zone__item, .menu-drop-zone, .practice-menu-board__item, .practice-menu-drop-zone')) return;
        event.preventDefault();
        event.stopPropagation();
    }, true);
}

function renderPracticeMenuDropZoneItems(halfKey) {
    const items = menuState.practiceMenu[halfKey] || [];
    if (!items.length) {
        return '<div class="menu-drop-zone__empty">把菜單拖曳到這裡，或手動新增。</div>';
    }
    return items.map((item, index) => `
        <div class="menu-drop-zone__item" draggable="true" data-practice-drag-kind="existing" data-half-key="${halfKey}" data-index="${index}" ondragstart="handlePracticeMenuExistingDragStart(event, '${halfKey}', ${index})" ondragend="handlePracticeMenuDragEnd()">
            <span>${escapeHtml(item.name || '未命名訓練')}</span>
            <button type="button" onclick="removePracticeMenuItem('${halfKey}', ${index})">&times;</button>
        </div>
    `).join('');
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

function renderPracticeMenuDropZones() {
    const firstZone = document.getElementById('menu-first-half-zone');
    const secondZone = document.getElementById('menu-second-half-zone');
    if (firstZone) firstZone.innerHTML = renderPracticeMenuDropZoneItems('first_half');
    if (secondZone) secondZone.innerHTML = renderPracticeMenuDropZoneItems('second_half');
    clearPracticeMenuDropIndicators();
}

async function savePracticeMenu() {
    await fetch('/api/practice_menu', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(menuState.practiceMenu)
    });
}

async function loadPracticeMenu() {
    try {
        const response = await fetch('/api/practice_menu');
        const data = await response.json();
        menuState.practiceMenu = {
            first_half: Array.isArray(data.first_half) ? data.first_half : [],
            second_half: Array.isArray(data.second_half) ? data.second_half : [],
            weekdays: Array.isArray(data.weekdays) ? data.weekdays : [],
            updated_at: data.updated_at || ''
        };
        renderPracticeMenuBoard();
        renderPracticeWeekdayCard();
    } catch (error) {
        console.error('Failed to load practice menu', error);
    }
}

async function addPracticeMenuItem(sourceType, sourceId, sourceName, halfKey) {
    const item = {
        source_type: sourceType,
        source_id: sourceId || null,
        name: sourceName || '未命名訓練'
    };
    menuState.practiceMenu[halfKey] = [...(menuState.practiceMenu[halfKey] || []), item];
    await savePracticeMenu();
    await loadPracticeMenu();
}

async function addManualPracticeMenuItem(halfKey) {
    const input = document.getElementById(halfKey === 'first_half' ? 'menu-first-half-manual' : 'menu-second-half-manual');
    const value = input?.value?.trim();
    if (!value) return;
    await addPracticeMenuItem('manual', null, value, halfKey);
    if (input) input.value = '';
}

async function removePracticeMenuItem(halfKey, index) {
    if (currentRole() !== 'captain') return;
    const nextItems = [...(menuState.practiceMenu[halfKey] || [])];
    nextItems.splice(index, 1);
    menuState.practiceMenu[halfKey] = nextItems;
    await savePracticeMenu();
    await loadPracticeMenu();
}

async function updatePracticeWeekdays() {
    const selected = Array.from(document.querySelectorAll('input[data-practice-weekday]:checked')).map((input) => Number(input.dataset.practiceWeekday));
    menuState.practiceMenu.weekdays = selected;
    await savePracticeMenu();
    await loadPracticeMenu();
}

function handlePracticeMenuDragStart(event, sourceType, sourceId, sourceName) {
    setMenuBuilderDragState(true);
    menuBuilderDragOpenTimer = window.setTimeout(() => {
        toggleMenuBuilder(true);
    }, 120);
    event.dataTransfer.setData('text/plain', JSON.stringify({
        drag_kind: 'source',
        source_type: sourceType,
        source_id: sourceId || null,
        name: sourceName || '未命名訓練'
    }));
}

function handlePracticeMenuExistingDragStart(event, halfKey, index) {
    const item = (menuState.practiceMenu[halfKey] || [])[index];
    if (!item) return;
    setMenuBuilderDragState(true);
    menuBuilderDragOpenTimer = window.setTimeout(() => {
        toggleMenuBuilder(true);
    }, 120);
    event.dataTransfer.setData('text/plain', JSON.stringify({
        drag_kind: 'existing',
        from_half: halfKey,
        from_index: index,
        item
    }));
}

function handlePracticeMenuDragEnd() {
    setMenuBuilderDragState(false);
    clearPracticeMenuDropIndicators();
}

function handlePracticeMenuDragOver(event) {
    event.preventDefault();
    const zone = event.currentTarget;
    if (!zone) return;
    const insertIndex = getPracticeMenuInsertIndex(zone, event.clientY);
    updatePracticeMenuDropIndicator(zone, insertIndex);
}

async function handlePracticeMenuDrop(event, halfKey) {
    event.preventDefault();
    try {
        const zone = event.currentTarget;
        const insertIndex = getPracticeMenuInsertIndex(zone, event.clientY);
        const payload = JSON.parse(event.dataTransfer.getData('text/plain'));
        return await performPracticeMenuDropFromPayload(payload, halfKey, zone, event.clientY);
        if (payload.drag_kind === 'existing') {
            const fromHalf = payload.from_half;
            const fromIndex = Number(payload.from_index);
            const sourceItems = [...(menuState.practiceMenu[fromHalf] || [])];
            const [movedItem] = sourceItems.splice(fromIndex, 1);
            if (!movedItem) return;
            const targetItems = fromHalf === halfKey ? sourceItems : [...(menuState.practiceMenu[halfKey] || [])];
            const adjustedIndex = fromHalf === halfKey && fromIndex < insertIndex ? insertIndex - 1 : insertIndex;
            const normalizedIndex = Math.max(0, Math.min(adjustedIndex, targetItems.length));
            targetItems.splice(normalizedIndex, 0, movedItem);
            menuState.practiceMenu[fromHalf] = sourceItems;
            menuState.practiceMenu[halfKey] = targetItems;
            await savePracticeMenu();
            await loadPracticeMenu();
            return;
        }
        const nextItems = [...(menuState.practiceMenu[halfKey] || [])];
        const normalizedIndex = Math.max(0, Math.min(insertIndex, nextItems.length));
        nextItems.splice(normalizedIndex, 0, {
            source_type: payload.source_type,
            source_id: payload.source_id || null,
            name: payload.name || '未命名訓練'
        });
        menuState.practiceMenu[halfKey] = nextItems;
        await savePracticeMenu();
        await loadPracticeMenu();
    } catch (error) {
        console.error('Failed to drop practice menu item', error);
    } finally {
        handlePracticeMenuDragEnd();
    }
}

function getPracticeMenuInsertIndex(zone, clientY) {
    if (!zone) return 0;
    const items = Array.from(zone.querySelectorAll('.menu-drop-zone__item, .practice-menu-board__item'));
    for (const item of items) {
        const rect = item.getBoundingClientRect();
        if (clientY < rect.top + (rect.height / 2)) {
            return Number(item.dataset.index || 0);
        }
    }
    return items.length;
}

function clearPracticeMenuDropIndicators() {
    document.querySelectorAll('.menu-drop-zone__item.drop-before, .menu-drop-zone__item.drop-after, .practice-menu-board__item.drop-before, .practice-menu-board__item.drop-after').forEach((item) => {
        item.classList.remove('drop-before', 'drop-after');
    });
    document.querySelectorAll('.menu-drop-zone.is-drop-target-empty, .practice-menu-drop-zone.is-drop-target-empty').forEach((zone) => {
        zone.classList.remove('is-drop-target-empty');
    });
}

function updatePracticeMenuDropIndicator(zone, insertIndex) {
    clearPracticeMenuDropIndicators();
    if (!zone) return;
    const items = Array.from(zone.querySelectorAll('.menu-drop-zone__item, .practice-menu-board__item'));
    if (!items.length) {
        zone.classList.add('is-drop-target-empty');
        return;
    }
    if (insertIndex >= items.length) {
        items[items.length - 1].classList.add('drop-after');
        return;
    }
    items[insertIndex].classList.add('drop-before');
}

function handlePracticeMenuDragLeave(event) {
    const zone = event.currentTarget;
    const relatedTarget = event.relatedTarget;
    if (zone && relatedTarget && zone.contains(relatedTarget)) return;
    clearPracticeMenuDropIndicators();
}

function initPracticeWeekdayListeners() {
    document.addEventListener('change', async (event) => {
        const target = event.target;
        if (target && target.matches('input[data-practice-weekday]')) {
            await updatePracticeWeekdays();
        }
    });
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
            alert(data.error || '儲存菜單失敗。');
            return;
        }
        menuState.editingId = data.item?.id || null;
        await refreshMenuData(true);
        generateMenu();
    } catch (error) {
        console.error('Failed to save menu item', error);
        alert('儲存菜單失敗。');
    }
}

async function deleteMenuItem() {
    const itemId = document.getElementById('menu-edit-id')?.value;
    if (!itemId) {
        alert('請先選擇要刪除的菜單。');
        return;
    }
    if (!confirm('確定要從菜單資料庫刪除這個菜單嗎？')) return;

    try {
        const response = await fetch(`/api/menu_data/${itemId}`, { method: 'DELETE' });
        const data = await response.json();
        if (!response.ok) {
            alert(data.error || '刪除菜單失敗。');
            return;
        }
        resetMenuEditor();
        await refreshMenuData(false);
        generateMenu();
    } catch (error) {
        console.error('Failed to delete menu item', error);
        alert('刪除菜單失敗。');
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
    syncMenuBuilderVisibility();
    await loadPracticeMenu();
    toggleMenuBuilder(true);
    ensureMenuEditorActionsPlacement();
    if (resultContainer) {
        resultContainer.innerHTML = '<div class="menu-empty-state">菜單資料庫載入中...</div>';
    }

    try {
        const data = await refreshMenuData(false);
        resetMenuEditor();
        toggleMenuEditor(false);
        toggleMenuBuilder(true);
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
