// ==========================================
// 本週菜單看板（類 Trello）：前半／後半兩欄。
// 隊長：拖曳把手排序或跨欄移動（滑鼠、觸控都可以），也可以用 ↑ ↓ ⇄ 按鈕；
// 從下方「項目庫」點「+前半／+後半」或直接拖進來；欄位底部可以手打新增。
// 每次變動立刻存檔。隊員看到的是同一張看板（唯讀）。
// ==========================================

const MENU_HALVES = [
    { key: 'first_half', name: '前半', other: 'second_half' },
    { key: 'second_half', name: '後半', other: 'first_half' },
];
const menuBoardState = { upcoming: [], saving: null, dirty: false, query: '' };
const menuDrag = {
    pointerId: null, started: false, source: null, originEl: null, ghost: null, placeholder: null,
    startX: 0, startY: 0, offsetX: 0, offsetY: 0, lastX: 0, lastY: 0, scrollTimer: null,
};

// --- data ------------------------------------------------------------------------

// Next practice from the practice calendar (falls back to the weekly days for visitors).
function getNextPracticeInfo() {
    const next = menuBoardState.upcoming[0];
    if (next) {
        const weekday = PRACTICE_WEEKDAY_NAMES[new Date(`${next.date}T00:00:00`).getDay()];
        return { date: next.date, weekday, start_min: next.start_min, end_min: next.end_min };
    }
    return { date: '', weekday: '' };
}

function takePracticeMenu(data) {
    menuState.practiceMenu = {
        first_half: Array.isArray(data.first_half) ? data.first_half : [],
        second_half: Array.isArray(data.second_half) ? data.second_half : [],
        weekdays: Array.isArray(data.weekdays) ? data.weekdays : [],
        updated_at: data.updated_at || '',
    };
    menuBoardState.rev = data.rev || 0; // which version this page is showing
    const undo = document.getElementById('mb-undo');
    if (undo) undo.hidden = true; // it would bring back a menu from before the other person's change
}

// Coming back to this tab: show what the others changed meanwhile.
document.addEventListener('visibilitychange', async () => {
    const page = document.getElementById('training-menu');
    if (document.hidden || menuBoardState.rev === undefined || !page?.offsetParent || menuBoardState.saving) return;
    if (page.querySelector('.mb-add input:focus') || document.querySelector('.mb-item.is-drag-origin')) return;
    const data = await apiJson('/api/practice_menu').catch(() => null);
    if (!data || menuBoardState.saving || data.rev === menuBoardState.rev) return;
    takePracticeMenu(data);
    renderPracticeMenuBoard();
});

async function loadPracticeMenu() {
    menuBoardState.failed = '';
    try {
        const [data, upcoming] = await Promise.all([
            apiJson('/api/practice_menu'),
            apiJson('/api/practice_calendar/upcoming').catch(() => []),
        ]);
        takePracticeMenu(data);
        menuBoardState.upcoming = upcoming;
        const next = getNextPracticeInfo();
        if (next.date && typeof loadCourtMonthRows === 'function') {
            await loadCourtMonthRows(next.date.slice(0, 7)).catch(() => null);
        }
        renderPracticeMenuBoard();
    } catch (error) {
        console.error('Failed to load practice menu', error);
        menuBoardState.failed = error.message;
        renderPracticeMenuBoard();
    }
}

// Save right away; the board was already re-rendered optimistically. Saves never overlap:
// a change made while one is in flight is sent right after it, so the newest state always wins.
function savePracticeMenu() {
    if (menuBoardState.failed) return Promise.resolve();
    if (menuBoardState.saving) {
        menuBoardState.dirty = true;
        return menuBoardState.saving;
    }
    menuBoardState.saving = (async () => {
        setMenuSaveStatus('saving');
        try {
            do {
                menuBoardState.dirty = false;
                const result = await apiJson('/api/practice_menu', { method: 'POST', body: { ...menuState.practiceMenu, rev: menuBoardState.rev } });
                menuBoardState.rev = result.practice_menu.rev;
                menuState.practiceMenu.updated_at = result.practice_menu?.updated_at || menuState.practiceMenu.updated_at;
            } while (menuBoardState.dirty);
            setMenuSaveStatus('saved');
        } catch (error) {
            if (error.status === 409 && error.payload?.practice_menu) {
                takePracticeMenu(error.payload.practice_menu);
                renderPracticeMenuBoard();
                showToast('剛剛有人也改了菜單，已換成最新的，你剛才那一步請再做一次。', 'info', 7000);
                return false;
            }
            setMenuSaveStatus('error');
            showToast(`菜單沒有存到：${error.message}`, 'error', 6000);
        } finally {
            menuBoardState.saving = null;
        }
    })();
    return menuBoardState.saving;
}

function setMenuSaveStatus(status) {
    const el = document.getElementById('mb-save-status');
    if (!el) return;
    el.dataset.status = status;
    el.innerHTML = {
        saving: '<i class="fas fa-circle-notch fa-spin"></i> 儲存中',
        saved: '<i class="fas fa-check"></i> 已儲存',
        error: '<i class="fas fa-exclamation-triangle"></i> 沒存到',
    }[status] || '';
}

function commitMenuChange() {
    renderPracticeMenuBoard();
    savePracticeMenu();
}

function menuLibraryRowByName(name) {
    const key = String(name || '').trim().toLowerCase();
    return menuState.rows.find((row) => String(row.name || '').trim().toLowerCase() === key) || null;
}

function addPracticeMenuItem(sourceType, sourceId, sourceName, halfKey) {
    if (!isCaptainRole()) return;
    const list = menuState.practiceMenu[halfKey] || [];
    list.push({ source_type: sourceType, source_id: sourceId || null, name: sourceName || '未命名訓練' });
    menuState.practiceMenu[halfKey] = list;
    commitMenuChange();
    flashMenuItem(halfKey, list.length - 1);
}

function addPracticeMenuFromLibrary(rowId, halfKey) {
    const row = menuState.rows.find((r) => Number(r.id) === Number(rowId));
    if (row) addPracticeMenuItem('library', row.id, row.name, halfKey);
}

function submitMenuAdd(event, halfKey) {
    event.preventDefault();
    const input = event.target.querySelector('input');
    const name = input.value.trim();
    if (!name) return;
    const row = menuLibraryRowByName(name);
    addPracticeMenuItem(row ? 'library' : 'manual', row?.id || null, row?.name || name, halfKey);
    document.querySelector(`.mb-col[data-half="${halfKey}"] .mb-add input`)?.focus();
}

function moveMenuItem(fromHalf, fromIndex, toHalf, toIndex) {
    const from = menuState.practiceMenu[fromHalf] || [];
    const [item] = from.splice(fromIndex, 1);
    if (!item) return;
    const to = fromHalf === toHalf ? from : (menuState.practiceMenu[toHalf] || []);
    const index = Math.max(0, Math.min(toIndex, to.length));
    to.splice(index, 0, item);
    menuState.practiceMenu[fromHalf] = from;
    menuState.practiceMenu[toHalf] = to;
    commitMenuChange();
    flashMenuItem(toHalf, index);
}

function nudgeMenuItem(halfKey, index, delta) {
    moveMenuItem(halfKey, index, halfKey, index + delta);
    document.querySelector(`.mb-item[data-half="${halfKey}"][data-index="${index + delta}"] [data-nudge="${delta}"]`)?.focus();
}

function switchMenuItemHalf(halfKey, index) {
    const other = MENU_HALVES.find((h) => h.key === halfKey).other;
    moveMenuItem(halfKey, index, other, (menuState.practiceMenu[other] || []).length);
}

function removePracticeMenuItem(halfKey, index) {
    if (!isCaptainRole()) return;
    const [removed] = (menuState.practiceMenu[halfKey] || []).splice(index, 1);
    commitMenuChange();
    if (removed) showMenuUndo(`已移除「${removed.name}」`, () => moveMenuBack(removed, halfKey, index));
}

function moveMenuBack(item, halfKey, index) {
    (menuState.practiceMenu[halfKey] = menuState.practiceMenu[halfKey] || []).splice(index, 0, item);
    commitMenuChange();
}

async function clearPracticeMenu() {
    if (!(await uiConfirm('清空本週菜單（前半、後半）？'))) return;
    const backup = JSON.parse(JSON.stringify(menuState.practiceMenu));
    menuState.practiceMenu.first_half = [];
    menuState.practiceMenu.second_half = [];
    commitMenuChange();
    showMenuUndo('已清空本週菜單', () => {
        menuState.practiceMenu = backup;
        commitMenuChange();
    });
}

function showMenuUndo(message, undo) {
    const bar = document.getElementById('mb-undo');
    if (!bar) return;
    clearTimeout(bar._timer);
    bar.hidden = false;
    bar.innerHTML = `<span>${escapeHtml(message)}</span><button type="button" class="link-btn">復原</button>`;
    bar.querySelector('button').onclick = () => { bar.hidden = true; undo(); };
    bar._timer = setTimeout(() => { bar.hidden = true; }, 6000);
}

function flashMenuItem(halfKey, index) {
    const el = document.querySelector(`.mb-item[data-half="${halfKey}"][data-index="${index}"]`);
    if (!el) return;
    el.classList.add('is-flash');
    setTimeout(() => el.classList.remove('is-flash'), 900);
}

// --- rendering ---------------------------------------------------------------------

function renderMenuItem(item, halfKey, index, count) {
    const captain = isCaptainRole();
    const other = MENU_HALVES.find((h) => h.key === halfKey).other === 'first_half' ? '前半' : '後半';
    return `
        <li class="mb-item" data-half="${halfKey}" data-index="${index}">
            ${captain ? '<button type="button" class="mb-handle" data-drag-handle aria-label="排序：拖曳，或用方向鍵" title="拖曳排序，或用方向鍵" data-html2canvas-ignore="true"><i class="fas fa-grip-vertical"></i></button>' : ''}
            <span class="mb-num">${index + 1}</span>
            <span class="mb-name">${escapeHtml(item.name || '未命名訓練')}</span>
            ${captain ? `<span class="mb-actions" data-html2canvas-ignore="true">
                <button type="button" data-nudge="-1" title="上移" aria-label="上移" ${index === 0 ? 'disabled' : ''} onclick="nudgeMenuItem('${halfKey}', ${index}, -1)"><i class="fas fa-arrow-up"></i></button>
                <button type="button" data-nudge="1" title="下移" aria-label="下移" ${index === count - 1 ? 'disabled' : ''} onclick="nudgeMenuItem('${halfKey}', ${index}, 1)"><i class="fas fa-arrow-down"></i></button>
                <button type="button" title="移到${other}" aria-label="移到${other}" onclick="switchMenuItemHalf('${halfKey}', ${index})"><i class="fas fa-exchange-alt"></i></button>
                <button type="button" class="mb-remove" title="移除" aria-label="移除" onclick="removePracticeMenuItem('${halfKey}', ${index})"><i class="fas fa-times"></i></button>
            </span>` : ''}
        </li>`;
}

function renderPracticeMenuBoard() {
    const container = document.getElementById('menu-practice-board');
    if (!container) return;
    if (menuBoardState.failed) { // an empty board here could be saved over the real menu
        container.innerHTML = loadFailedHtml(menuBoardState.failed, 'loadPracticeMenu()');
        return;
    }
    const captain = isCaptainRole();
    const next = getNextPracticeInfo();
    const courts = next.date && typeof getPracticeCourtSummary === 'function' ? getPracticeCourtSummary(next.date) : [];
    const fmt = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const title = next.date ? `${Number(next.date.slice(5, 7))}/${Number(next.date.slice(8))}（${next.weekday}）` : '';

    const columns = MENU_HALVES.map((half, i) => {
        const items = menuState.practiceMenu[half.key] || [];
        const court = courts[i];
        return `
            <section class="mb-col" data-half="${half.key}">
                <header class="mb-col__head">
                    <strong>${half.name}</strong>
                    ${court ? `<span class="mb-court${court.hasCourt ? ' is-on' : ''}">${escapeHtml(court.label)}・${escapeHtml(court.hasCourt ? court.value : '沒場')}</span>` : ''}
                    <span class="mb-count">${items.length} 項</span>
                </header>
                <ol class="mb-list" data-half="${half.key}">
                    ${items.map((item, index) => renderMenuItem(item, half.key, index, items.length)).join('')}
                    ${items.length ? '' : `<li class="mb-empty">${captain ? '拖曳項目到這裡，或從下面新增' : '還沒排'}</li>`}
                </ol>
                ${captain ? `<form class="mb-add" onsubmit="submitMenuAdd(event, '${half.key}')" data-html2canvas-ignore="true">
                    <i class="fas fa-plus"></i>
                    <input type="text" list="mb-library-names" maxlength="80" placeholder="加一項，可以打字搜尋" aria-label="新增到${half.name}">
                </form>` : ''}
            </section>`;
    }).join('');

    container.innerHTML = `
        <div class="mb-board" data-practice-menu-export="true">
            <div class="mb-head">
                <div>
                    <h4 class="mb-title">本週菜單${title ? ` <span>${escapeHtml(title)}</span>` : ''}${next.start_min != null ? `<small>${fmt(next.start_min)}–${fmt(next.end_min)}</small>` : ''}</h4>
                    <p class="mb-sub">${/^\d{4}-\d\d-\d\d/.test(menuState.practiceMenu.updated_at) ? `${shortDateLabel(menuState.practiceMenu.updated_at.slice(0, 10))}更新` : (captain ? '把項目拖進前半、後半，或按「自動排」。' : '隊長還沒排菜單。')}
                        ${captain ? '<span id="mb-save-status" class="mb-save" aria-live="polite" data-html2canvas-ignore="true"></span>' : ''}</p>
                </div>
                <div class="mb-head__actions" data-html2canvas-ignore="true">
                    ${captain ? `
                        <details class="ui-pop">
                            <summary class="court-btn"><i class="fas fa-magic"></i> 自動排</summary>
                            <div class="ui-pop__panel mb-auto__panel">
                                <label class="switch-row"><span>前半幾項</span><input type="number" id="menu-auto-first-count" min="0" max="12" value="3"></label>
                                <label class="switch-row"><span>後半幾項</span><input type="number" id="menu-auto-second-count" min="0" max="12" value="3"></label>
                                <p>看那天有沒有場，從下面項目庫篩選出來的項目裡挑。會取代現在的菜單，可以復原。</p>
                                <button type="button" class="court-btn court-btn--primary" onclick="this.closest('details').open = false; autoGeneratePracticeMenu()">排出來</button>
                            </div>
                        </details>` : ''}
                    <details class="ui-pop">
                        <summary class="court-btn court-btn--icon" aria-label="更多" title="更多"><i class="fas fa-ellipsis-h"></i></summary>
                        <div class="ui-pop__panel ui-pop__panel--menu">
                            <button type="button" onclick="this.closest('details').open = false; downloadPracticeMenuBoardAsPng()"><i class="fas fa-download"></i><span>下載圖片</span></button>
                            ${captain ? `<button type="button" class="is-danger" onclick="this.closest('details').open = false; clearPracticeMenu()"><i class="far fa-trash-alt"></i><span>清空菜單</span></button>` : ''}
                        </div>
                    </details>
                </div>
            </div>
            <div class="mb-cols">${columns}</div>
            <div id="mb-undo" class="mb-undo" hidden></div>
            <datalist id="mb-library-names">${menuState.rows.map((r) => `<option value="${escapeHtml(r.name)}"></option>`).join('')}</datalist>
        </div>`;
}

// --- 項目庫 (library) -----------------------------------------------------------------

function setMenuLibraryQuery(value) {
    menuBoardState.query = value.trim().toLowerCase();
    menuBoardState.showAll = false;
    renderPlanSources();
}

function renderLibraryItem(row) {
    const captain = isCaptainRole();
    const meta = [
        (row.court_modes || []).join('/'),
        row.people_count ? `${row.people_count} 人+` : '',
        (row.difficulty_levels || []).join('/'),
        (row.fatigue_levels || []).join('/'),
    ].filter(Boolean).join(' · ');
    return `
        <li class="mb-lib-item" data-library-id="${Number(row.id)}">
            ${captain ? '<button type="button" class="mb-handle" data-drag-handle aria-label="拖曳到菜單" title="拖曳到前半或後半"><i class="fas fa-grip-vertical"></i></button>' : ''}
            <div class="mb-lib-item__main">
                <span class="mb-lib-item__name">${escapeHtml(row.name)}</span>
                <span class="mb-lib-item__meta">${escapeHtml(meta || '—')}</span>
                ${(row.focuses || []).length ? `<span class="mb-tags">${row.focuses.slice(0, 4).map((f) => `<span>${escapeHtml(f)}</span>`).join('')}</span>` : ''}
            </div>
            ${captain ? `<button type="button" class="mb-lib-item__edit" title="編輯項目" aria-label="編輯「${escapeHtml(row.name)}」" onclick="editMenuItem(${Number(row.id)})"><i class="fas fa-pen"></i></button>
            <span class="mb-lib-item__add">
                <button type="button" onclick="addPracticeMenuFromLibrary(${Number(row.id)}, 'first_half')">+ 前半</button>
                <button type="button" onclick="addPracticeMenuFromLibrary(${Number(row.id)}, 'second_half')">+ 後半</button>
            </span>` : ''}
        </li>`;
}

const LIBRARY_SHOWN = 18;

function renderPlanSources() {
    const root = document.getElementById('menu-result');
    if (!root) return;
    if (!menuState.rows.length) {
        root.innerHTML = `<div class="empty-state"><i class="fas fa-dumbbell"></i><strong>項目庫是空的</strong><p>${isCaptainRole() ? '新增幾個常練的項目，或從 Notion 匯入 CSV。' : '隊長還沒有加項目。'}</p></div>`;
        return;
    }
    const q = menuBoardState.query;
    const added = menuBoardState.added || new Set(); // added just now: on top, so the person sees it arrived
    const sorted = sortMenuRows(menuState.matchingRows || []);
    const rows = [...sorted.filter((row) => added.has(row.id)), ...sorted.filter((row) => !added.has(row.id))].filter((row) => !q || [row.name, ...(row.focuses || [])].join(' ').toLowerCase().includes(q));
    const shown = menuBoardState.showAll ? rows : rows.slice(0, LIBRARY_SHOWN);
    const count = document.getElementById('menu-library-count');
    if (count) count.textContent = rows.length === menuState.rows.length ? `${rows.length} 項` : `${rows.length} / ${menuState.rows.length} 項`;
    root.innerHTML = rows.length
        ? `<ul class="mb-lib">${shown.map(renderLibraryItem).join('')}</ul>
           ${rows.length > shown.length ? `<div class="mb-lib-more"><button type="button" class="court-btn" onclick="menuBoardState.showAll = true; renderPlanSources()">顯示全部 ${rows.length} 項</button></div>` : ''}`
        : '<div class="empty-state"><i class="fas fa-search"></i><strong>找不到符合的項目</strong><p>換個關鍵字，或放寬篩選。</p><button type="button" class="court-btn" onclick="resetMenuFilters()">清除篩選</button></div>';
}

// --- pointer drag (mouse + touch + pen) ------------------------------------------------

function initMenuDrag() {
    document.addEventListener('pointerdown', (event) => {
        const handle = event.target.closest('#menu [data-drag-handle]');
        if (!handle || event.button > 0 || !isCaptainRole()) return;
        const item = handle.closest('.mb-item, .mb-lib-item');
        if (!item) return;
        event.preventDefault();
        const rect = item.getBoundingClientRect();
        Object.assign(menuDrag, {
            pointerId: event.pointerId, started: false, originEl: item,
            source: item.classList.contains('mb-item')
                ? { kind: 'item', half: item.dataset.half, index: Number(item.dataset.index) }
                : { kind: 'library', id: Number(item.dataset.libraryId) },
            startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY,
            offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top,
        });
        try { handle.setPointerCapture(event.pointerId); } catch (error) { /* synthetic / already released */ }
    });
    document.addEventListener('pointermove', (event) => {
        if (event.pointerId !== menuDrag.pointerId) return;
        menuDrag.lastX = event.clientX;
        menuDrag.lastY = event.clientY;
        if (!menuDrag.started) {
            if (Math.hypot(event.clientX - menuDrag.startX, event.clientY - menuDrag.startY) < 5) return;
            startMenuDrag();
        }
        event.preventDefault();
        positionMenuGhost();
        updateMenuPlaceholder();
    }, { passive: false });
    document.addEventListener('pointerup', (event) => {
        if (event.pointerId === menuDrag.pointerId) finishMenuDrag(true);
    });
    document.addEventListener('pointercancel', (event) => {
        if (event.pointerId === menuDrag.pointerId) finishMenuDrag(false);
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && menuDrag.started) finishMenuDrag(false);
        // the handle also works from the keyboard: ↑ ↓ to reorder, ← → to change half
        const item = event.target.closest?.('#menu .mb-item [data-drag-handle]')?.closest('.mb-item');
        const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
        if (!item || !(step || ['ArrowLeft', 'ArrowRight'].includes(event.key))) return;
        event.preventDefault();
        const half = item.dataset.half;
        const index = Number(item.dataset.index);
        let to = [half, index + step];
        if (step) {
            if (to[1] < 0 || to[1] >= (menuState.practiceMenu[half] || []).length) return;
            moveMenuItem(half, index, half, to[1]);
        } else {
            const target = event.key === 'ArrowLeft' ? 'first_half' : 'second_half';
            if (target === half) return;
            to = [target, (menuState.practiceMenu[target] || []).length];
            moveMenuItem(half, index, ...to);
        }
        document.querySelector(`.mb-item[data-half="${to[0]}"][data-index="${to[1]}"] [data-drag-handle]`)?.focus();
    });
}

function startMenuDrag() {
    const origin = menuDrag.originEl;
    const rect = origin.getBoundingClientRect();
    menuDrag.started = true;
    const ghost = origin.cloneNode(true);
    ghost.classList.add('mb-ghost');
    ghost.style.width = `${Math.min(rect.width, 420)}px`;
    document.body.appendChild(ghost);
    menuDrag.ghost = ghost;
    menuDrag.offsetX = Math.min(menuDrag.offsetX, Math.min(rect.width, 420) - 20);
    const placeholder = document.createElement('li');
    placeholder.className = 'mb-placeholder';
    placeholder.style.height = `${Math.min(rect.height, 64)}px`;
    menuDrag.placeholder = placeholder;
    if (menuDrag.source.kind === 'item') {
        origin.classList.add('is-drag-origin');
        origin.after(placeholder);
    }
    document.body.classList.add('is-menu-dragging');
    menuDrag.scrollTimer = setInterval(autoScrollMenuDrag, 16);
}

function positionMenuGhost() {
    const { ghost } = menuDrag;
    if (!ghost) return;
    ghost.style.transform = `translate(${menuDrag.lastX - menuDrag.offsetX}px, ${menuDrag.lastY - menuDrag.offsetY}px) rotate(1.5deg)`;
}

// The page scrolls inside .content-wrapper (not window): scroll whichever ancestor scrolls.
function menuScroller() {
    let el = document.getElementById('menu');
    while (el && el !== document.body) {
        const style = getComputedStyle(el);
        if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight) return el;
        el = el.parentElement;
    }
    return document.scrollingElement;
}

function autoScrollMenuDrag() {
    const scroller = menuDrag.scroller || (menuDrag.scroller = menuScroller());
    const rect = scroller === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
    const edge = 80;
    const y = menuDrag.lastY;
    let dy = 0;
    if (y < rect.top + edge) dy = -Math.ceil((rect.top + edge - y) / 3);
    else if (y > rect.bottom - edge) dy = Math.ceil((y - (rect.bottom - edge)) / 3);
    if (dy) {
        scroller.scrollTop += Math.max(-40, Math.min(40, dy));
        updateMenuPlaceholder();
    }
}

function updateMenuPlaceholder() {
    const target = document.elementFromPoint(menuDrag.lastX, menuDrag.lastY);
    const col = target?.closest('.mb-col');
    document.querySelectorAll('.mb-col.is-drop-target').forEach((el) => el !== col && el.classList.remove('is-drop-target'));
    if (!col) {
        if (menuDrag.source.kind === 'library') menuDrag.placeholder.remove();
        return;
    }
    col.classList.add('is-drop-target');
    const list = col.querySelector('.mb-list');
    const items = [...list.querySelectorAll('.mb-item:not(.is-drag-origin)')];
    const before = items.find((el) => {
        const r = el.getBoundingClientRect();
        return menuDrag.lastY < r.top + r.height / 2;
    });
    if (before) {
        if (before.previousElementSibling !== menuDrag.placeholder) list.insertBefore(menuDrag.placeholder, before);
    } else if (list.lastElementChild !== menuDrag.placeholder) {
        const empty = list.querySelector('.mb-empty');
        list.insertBefore(menuDrag.placeholder, empty || null);
    }
}

function finishMenuDrag(drop) {
    const { source, placeholder, started } = menuDrag;
    clearInterval(menuDrag.scrollTimer);
    menuDrag.ghost?.remove();
    document.body.classList.remove('is-menu-dragging');
    document.querySelectorAll('.mb-col.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
    menuDrag.originEl?.classList.remove('is-drag-origin');
    let target = null;
    if (drop && started && placeholder?.isConnected) {
        const list = placeholder.closest('.mb-list');
        // position = number of items above the placeholder, not counting the one being dragged
        let position = 0;
        for (const el of list.children) {
            if (el === placeholder) break;
            if (el.classList.contains('mb-item') && el !== menuDrag.originEl) position += 1;
        }
        target = { half: list.dataset.half, index: position };
    }
    placeholder?.remove();
    Object.assign(menuDrag, { pointerId: null, started: false, source: null, originEl: null, ghost: null, placeholder: null, scroller: null });
    if (!target) return;
    if (source.kind === 'item') {
        if (source.half === target.half && source.index === target.index) return;
        moveMenuItem(source.half, source.index, target.half, target.index);
    } else {
        const row = menuState.rows.find((r) => Number(r.id) === source.id);
        if (!row) return;
        const list = menuState.practiceMenu[target.half] || [];
        list.splice(target.index, 0, { source_type: 'library', source_id: row.id, name: row.name });
        menuState.practiceMenu[target.half] = list;
        commitMenuChange();
        flashMenuItem(target.half, target.index);
    }
}

window.addEventListener('load', initMenuDrag);
