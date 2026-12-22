
const menuState = {
    rows: [],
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
    ['menu-players', 'menu-plan-size'].forEach((id) => {
        const element = document.getElementById(id);
        if (element) {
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

    const backup = JSON.parse(JSON.stringify(menuState.practiceMenu));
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
    if ((await savePracticeMenu()) === false) return; // someone else changed the menu: theirs is shown now
    showMenuUndo('已自動排好', () => {
        menuState.practiceMenu = backup;
        commitMenuChange();
    });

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
    menuState.matchingRows = getFilteredMenuRows();
    menuState.generatedRows = pickRecommendedMenuRows(menuState.matchingRows, filters);
    const count = [filters.focuses, filters.complexities, filters.fatigueLevels, filters.difficultyLevels].reduce((sum, list) => sum + list.length, 0)
        + (filters.maxPlayers !== 12 ? 1 : 0);
    const badge = document.getElementById('menu-filter-count');
    if (badge) {
        badge.textContent = count || '';
        badge.hidden = !count;
    }
    renderPlanSources();
}

function setMenuCourtMode(value) {
    document.getElementById('menu-court-mode').value = value;
    document.querySelectorAll('#menu-court-seg button').forEach((button) => {
        button.classList.toggle('is-active', button.dataset.value === value);
        button.setAttribute('aria-pressed', String(button.dataset.value === value));
    });
    generateMenu();
}

function stepMenuPlayers(delta) {
    const input = document.getElementById('menu-players');
    input.value = Math.max(1, Math.min(12, (Number.parseInt(input.value, 10) || 12) + delta));
    generateMenu();
}

function resetMenuFilters() {
    document.getElementById('menu-players').value = 12;
    document.querySelectorAll('#menu .menu-chip-grid input[type="checkbox"]').forEach((input) => { input.checked = false; });
    const search = document.getElementById('menu-search');
    if (search) search.value = '';
    menuBoardState.query = '';
    syncCustomCheckboxState();
    setMenuCourtMode('');
}

function getTeamResourceKind(url) {
    const text = String(url || '').toLowerCase();
    const kinds = [
        [/notion\.(so|site|com)/, 'notion', 'Notion', 'fas fa-book-open'],
        [/\/forms\/|forms\.gle\//, 'form', 'Google 表單', 'fas fa-clipboard-list'],
        [/\/spreadsheets\//, 'sheet', 'Google 試算表', 'fas fa-table'],
        [/\/presentation\//, 'slide', 'Google 簡報', 'fas fa-tv'],
        [/\/document\//, 'doc', 'Google 文件', 'fas fa-file-alt'],
        [/drive\.google\.com/, 'drive', 'Google 雲端硬碟', 'fas fa-folder'],
    ];
    const [, key, label, icon] = kinds.find(([pattern]) => pattern.test(text)) || [];
    if (key) return { key, label, icon };
    return { key: 'link', label: text.replace(/^https?:\/\/(www\.)?/, '').split('/')[0] || '連結', icon: 'fas fa-link' };
}

// ---- 項目庫 editing (captain): one dialog for new and existing items ----
function menuChipField(label, name, options, selected) {
    const values = [...new Set([...options, ...selected])];
    return `<fieldset class="chip-field"><legend>${label}</legend><div class="chip-row">${values.map((value) => `
        <label class="chip"><input type="checkbox" name="${name}" value="${escapeHtml(value)}" ${selected.includes(value) ? 'checked' : ''}><span>${escapeHtml(value)}</span></label>`).join('')}</div></fieldset>`;
}

function editMenuItem(itemId = null) {
    const row = itemId ? menuState.rows.find((item) => Number(item.id) === Number(itemId)) : null;
    const known = menuState.filters;
    const list = (values, fallback) => (values?.length ? values : fallback);
    uiSheet({
        title: row ? '編輯項目' : '新增訓練項目',
        ok: row ? '儲存' : '新增',
        html: `
            <label class="sheet-field"><span>名稱</span><input name="name" maxlength="120" value="${escapeHtml(row?.name || '')}" placeholder="例如：隔網三人聯防" autofocus></label>
            <label class="sheet-field sheet-field--short"><span>最少幾個人</span><input name="people" type="number" min="1" max="12" value="${row?.people_count || 2}"></label>
            ${menuChipField('場地', 'court_modes', ['有場', '沒場'], row?.court_modes || ['有場'])}
            ${menuChipField('練什麼', 'focuses', list(known.focuses, ['上手', '下手', '扣球', '發球', '反應', '小球', '配合', '體能']), row?.focuses || [])}
            <label class="sheet-field"><span>其他重點（用逗號分開，可以不填）</span><input name="more" maxlength="80" placeholder="例如：攔網, 滾翻"></label>
            ${menuChipField('練法', 'complexities', list(known.complexities, ['拆分', '串接']), row?.complexities || [])}
            ${menuChipField('多累', 'fatigue_levels', list(known.fatigue_levels, ['輕鬆', '普通', '累', '超累']), row?.fatigue_levels || [])}
            ${menuChipField('難度', 'difficulty_levels', list(known.difficulty_levels, ['簡單', '普通', '困難']), row?.difficulty_levels || [])}`,
        extra: row ? { label: '刪除', danger: true, run: () => deleteMenuItem(row) } : null,
        onSubmit: async (form) => {
            const checked = (name) => [...form.querySelectorAll(`input[name="${name}"]:checked`)].map((input) => input.value);
            const name = form.elements.name.value.trim();
            if (!name) throw new Error('先幫這個項目取個名字。');
            if (!checked('court_modes').length) throw new Error('選一下有場還是沒場的時候可以練。');
            const more = form.elements.more.value.split(/[,，、]/).map((text) => text.trim()).filter(Boolean);
            const before = new Set(menuState.rows.map((item) => item.id));
            await apiJson(row ? `/api/menu_data/${row.id}` : '/api/menu_data', {
                method: row ? 'PUT' : 'POST',
                body: {
                    name, people_count: form.elements.people.value || 1,
                    focuses: [...new Set([...checked('focuses'), ...more])].join(', '), court_modes: checked('court_modes').join(', '),
                    complexities: checked('complexities').join(', '), fatigue_levels: checked('fatigue_levels').join(', '), difficulty_levels: checked('difficulty_levels').join(', '),
                },
            });
            await refreshMenuData();
            if (!row) showNewLibraryItem(before);
            showToast(row ? '已儲存' : `已新增「${name}」`, 'success');
        },
    });
}

function showNewLibraryItem(before) {
    const item = menuState.rows.find((entry) => !before.has(entry.id));
    if (!item) return;
    menuBoardState.added = (menuBoardState.added || new Set()).add(item.id);
    if (menuBoardState.query || !(menuState.matchingRows || []).some((entry) => entry.id === item.id)) resetMenuFilters(); // a filter could hide it
    else renderPlanSources();
    setTimeout(() => {
        const el = document.querySelector(`.mb-lib-item[data-library-id="${Number(item.id)}"]`);
        el?.classList.add('is-new');
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 120);
}

async function deleteMenuItem(row) {
    if (!(await uiConfirm(`刪除「${row.name}」？之後排菜單就選不到它，已經排好的菜單不受影響。`))) return false;
    await apiJson(`/api/menu_data/${row.id}`, { method: 'DELETE' });
    await refreshMenuData();
    showToast('已刪除', 'success');
    return true;
}

function openMenuImport() {
    uiSheet({
        title: '匯入項目庫',
        lead: '從 Notion 匯出的菜單 CSV 可以直接用。',
        ok: '匯入',
        html: `
            <label class="sheet-field"><span>CSV 檔</span><input type="file" name="file" accept=".csv,text/csv"></label>
            <label class="switch-row"><span>取代現在的項目庫<small>關著就是把新的加進來</small></span><input type="checkbox" class="switch" name="replace"></label>
            <p class="muted sheet-note">原始資料：<a href="https://www.notion.so/275a2199cbd48085a7a4c39f9fdcd0ae?v=275a2199cbd4802e9e5d000cd85c37ec" target="_blank" rel="noopener">Notion 菜單資料庫</a></p>`,
        onSubmit: async (form) => {
            const file = form.elements.file.files[0];
            if (!file) throw new Error('先選一個 CSV 檔。');
            const replace = form.elements.replace.checked;
            if (replace && !(await uiConfirm(`取代整個項目庫？現在的 ${menuState.rows.length} 個項目會換成 CSV 裡的內容，沒辦法復原。`, { ok: '取代', danger: true }))) return false;
            const body = new FormData();
            body.append('file', file);
            body.append('replace', replace ? 'true' : 'false');
            const data = await apiJson('/api/menu_data/import', { method: 'POST', body });
            await refreshMenuData();
            showToast(`已匯入 ${data.count || 0} 個項目`, 'success');
            return true;
        },
    });
}

async function refreshMenuData() {
    const data = await apiJson('/api/menu_data');
    menuState.rows = Array.isArray(data.rows) ? data.rows : [];
    const checked = new Set([...document.querySelectorAll('#menu .menu-chip-grid input:checked')].map((input) => `${input.name}|${input.value}`));
    menuState.filters = data.filters || menuState.filters;
    renderMenuFilterOptions(menuState.filters);
    document.querySelectorAll('#menu .menu-chip-grid input').forEach((input) => { input.checked = checked.has(`${input.name}|${input.value}`); });
    syncCustomCheckboxState();
    generateMenu();
    const names = document.getElementById('mb-library-names');
    if (names) names.innerHTML = menuState.rows.map((row) => `<option value="${escapeHtml(row.name)}"></option>`).join('');
}

let trainingMenuInitialized = false;

async function ensureTrainingMenu() {
    if (trainingMenuInitialized) {
        await loadPracticeMenu();
        return;
    }
    const result = document.getElementById('menu-result');
    result.innerHTML = '<div class="skeleton skeleton--card"></div>';
    try {
        await Promise.all([loadPracticeMenu(), refreshMenuData()]);
        initMenuFilterAutoRefresh();
        trainingMenuInitialized = true;
    } catch (error) {
        console.error('Failed to load training menu', error);
        result.innerHTML = '<div class="empty-state"><i class="fas fa-cloud"></i><strong>項目庫載入失敗</strong><button type="button" class="court-btn" onclick="ensureTrainingMenu()">再試一次</button></div>';
    }
}
