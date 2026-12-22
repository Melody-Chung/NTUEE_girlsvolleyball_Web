// ==========================================
// 練球日曆：所有人都看得到哪天練球、幾點，旁邊對照場單抽到的場地。
// 隊長可以排這個月和下個月：點日期 → 不練 / 18:00–22:00 / 自訂時間，也可以標比賽（盃賽、時間、對手）。
// 每場比賽有自己的比賽文，比賽前 14 天會出現在首頁練球文下面讓大家留言。
// ==========================================

const practiceCalState = { month: '', months: [], data: {}, selected: '', editingMatch: 0, matchOpen: false, weekFormOpen: false };
const PC_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function pcMonthId(offset = 0) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function pcFmt(minutes) {
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function pcShort(minutes) {
    return minutes % 60 ? pcFmt(minutes) : String(minutes / 60);
}

// 'W16' -> '第 16 週'; 寒訓 / 暑訓 as they are.
function weekLabelText(label, short = false) {
    const match = /^W(\d+)$/.exec(label || '');
    if (match) return short ? `${match[1]}週` : `第 ${match[1]} 週`;
    return label || '';
}

function pcSlotNames(count) {
    return count === 2 ? ['前', '後'] : Array.from({ length: count }, (_, i) => String(i + 1));
}

async function initPracticeCalendar() {
    if (!document.getElementById('practice-calendar')) return;
    practiceCalState.months = [pcMonthId(0), pcMonthId(1)];
    if (!practiceCalState.months.includes(practiceCalState.month)) practiceCalState.month = practiceCalState.months[0];
    await loadPracticeCalendar(practiceCalState.month);
}

async function loadPracticeCalendar(month) {
    const root = document.getElementById('practice-calendar');
    practiceCalState.month = month;
    try {
        practiceCalState.data[month] = await apiJson(`/api/practice_calendar?month=${month}`);
        renderPracticeCalendar();
    } catch (error) {
        root.innerHTML = loadFailedHtml(error.message, `loadPracticeCalendar('${month}')`);
    }
}

function pcCanEdit(data) {
    return isCaptainRole() && data?.editable;
}

function renderPracticeCalendar() {
    const root = document.getElementById('practice-calendar');
    const data = practiceCalState.data[practiceCalState.month];
    if (!root || !data) return;
    const editable = pcCanEdit(data);
    const names = pcSlotNames(data.slots.length);
    const first = new Date(`${data.month}-01T00:00:00`);
    const blanks = Array.from({ length: first.getDay() }, () => '<span class="pc-day pc-day--blank" aria-hidden="true"></span>').join('');
    const practiceCount = data.days.filter((d) => d.practice).length;
    const mismatch = data.days.filter((d) => d.date >= data.today && d.practice && !Object.keys(d.courts).length).length;

    const cells = data.days.map((day) => {
        const dayNum = Number(day.date.slice(8));
        const courts = data.slots.map((slot, i) => {
            const got = day.courts[slot.key] || [];
            return `<span class="pc-court${got.length ? ' is-won' : ''}">${names[i]}${got.length ? escapeHtml(got.join('、')) : '×'}</span>`;
        }).join('');
        const anyCourt = Object.keys(day.courts).length > 0;
        const matches = day.matches || [];
        const classes = ['pc-day', matches.length ? 'has-match' : '',
            day.practice ? 'is-practice' : 'is-off',
            day.date === data.today ? 'is-today' : '',
            day.date < data.today ? 'is-past' : '',
            day.date === practiceCalState.selected ? 'is-selected' : '',
            !day.practice && anyCourt ? 'has-spare-court' : ''].filter(Boolean).join(' ');
        const weekday = PC_WEEKDAYS[new Date(`${day.date}T00:00:00`).getDay()];
        const matchText = matches.map((m) => `比賽 ${m.time ? `${m.time} ` : ''}${m.cup}${m.opponent ? ` vs ${m.opponent}` : ''}`).join('、');
        const label = `${Number(day.date.slice(5, 7))}/${dayNum}（${weekday}）${day.practice ? `練球 ${pcFmt(day.start_min)}–${pcFmt(day.end_min)}` : '不練'}${matchText ? `・${matchText}` : ''}`;
        const inner = `
            <span class="pc-day__num">${dayNum}</span>
            ${day.practice ? `<span class="pc-day__time">${pcShort(day.start_min)}–${pcShort(day.end_min)}</span>` : ''}
            ${day.practice || anyCourt ? `<span class="pc-day__courts">${courts}</span>` : ''}
            ${matches.map((m) => `<span class="pc-match" title="${escapeHtml(`${m.time ? `${m.time} ` : ''}${m.cup}${m.opponent ? ` vs ${m.opponent}` : ''}`)}"><i class="fas fa-trophy"></i>${escapeHtml(m.cup)}</span>`).join('')}`;
        return editable
            ? `<button type="button" class="${classes}" aria-label="${escapeHtml(label)}" aria-pressed="${day.date === practiceCalState.selected}" onclick="selectPracticeDay('${day.date}')">${inner}</button>`
            : `<div class="${classes}" title="${escapeHtml(label)}">${inner}</div>`;
    }).join('');

    const tabs = practiceCalState.months.map((month) => `
        <button type="button" role="tab" class="pc-tab${month === data.month ? ' is-active' : ''}" aria-selected="${month === data.month}" onclick="loadPracticeCalendar('${month}')">${Number(month.slice(5))} 月</button>`).join('');

    root.innerHTML = `
        <div class="pc-head">
            <div>
                <h3 class="pc-title">練球日曆</h3>
                <p class="pc-sub">${practiceCount ? `這個月練 ${practiceCount} 次` : '這個月還沒排練球'}${data.configured ? '' : '（依每週固定練球日）'}${mismatch ? `・<strong>${mismatch} 天場單還沒抽到場</strong>` : ''}</p>
                ${renderSemesterLine(data)}
            </div>
            <div class="pc-tabs" role="tablist" aria-label="月份">${tabs}</div>
        </div>
        <div class="pc-legend">
            <span><i class="pc-key pc-key--practice"></i>練球</span>
            <span><i class="pc-key pc-key--court"></i>場單抽到的場（${names.join('／')}）</span>
            <span><i class="pc-key pc-key--spare"></i>有場但沒排練球</span>
            <span><i class="pc-key pc-key--match"></i>比賽</span>
            ${editable ? '<span class="pc-legend__hint"><i class="fas fa-hand-pointer"></i> 點日期排練球、標比賽</span>' : ''}
        </div>
        <div class="pc-grid" role="grid">
            ${PC_WEEKDAYS.map((w) => `<span class="pc-weekday">${w}</span>`).join('')}
            ${blanks}${cells}
        </div>
        ${editable ? `<div class="pc-editor" id="pc-editor">${renderPracticeDayEditor(data)}</div>` : ''}`;
}

function pcTimeOptions(selected) {
    const out = [];
    for (let t = 6 * 60; t <= 24 * 60; t += 30) out.push(`<option value="${pcFmt(t)}" ${t === selected ? 'selected' : ''}>${pcFmt(t)}</option>`);
    return out.join('');
}

function renderPracticeDayEditor(data) {
    const day = data.days.find((d) => d.date === practiceCalState.selected);
    if (!day) {
        return `<div class="pc-editor__empty">
            <span>點日曆上的日期，設定要不要練、幾點練。</span>
            ${data.configured ? `<button type="button" class="link-btn" onclick="resetPracticeMonth('${data.month}')">恢復成每週固定練球日</button>` : ''}
        </div>`;
    }
    const def = data.default;
    const isDefault = day.practice && day.start_min === def.start_min && day.end_min === def.end_min;
    const isCustom = day.practice && !isDefault;
    const weekday = PC_WEEKDAYS[new Date(`${day.date}T00:00:00`).getDay()];
    return `
        <div class="pc-editor__date">${Number(day.date.slice(5, 7))}/${Number(day.date.slice(8))}（${weekday}）</div>
        <div class="pc-seg" role="radiogroup" aria-label="這天">
            <button type="button" role="radio" aria-checked="${!day.practice}" class="pc-seg__btn${!day.practice ? ' is-active' : ''}" onclick="savePracticeDay('${day.date}', false)">不練</button>
            <button type="button" role="radio" aria-checked="${isDefault}" class="pc-seg__btn${isDefault ? ' is-active' : ''}" onclick="savePracticeDay('${day.date}', true, '${pcFmt(def.start_min)}', '${pcFmt(def.end_min)}')">${pcFmt(def.start_min)}–${pcFmt(def.end_min)}</button>
            <button type="button" role="radio" aria-checked="${isCustom}" class="pc-seg__btn${isCustom ? ' is-active' : ''}" onclick="document.getElementById('pc-custom').hidden = false">自訂</button>
        </div>
        <button type="button" class="pc-seg__btn pc-match-toggle${practiceCalState.matchOpen ? ' is-open' : ''}" aria-expanded="${practiceCalState.matchOpen}" onclick="toggleCalendarMatches()"><i class="fas fa-trophy"></i> 比賽${(day.matches || []).length ? `<span class="pc-match-toggle__count">${day.matches.length}</span>` : ''}<i class="fas fa-chevron-${practiceCalState.matchOpen ? 'up' : 'down'}"></i></button>
        <form id="pc-custom" class="pc-custom" ${isCustom ? '' : 'hidden'} onsubmit="event.preventDefault(); savePracticeDay('${day.date}', true, this.start.value, this.end.value)">
            <select name="start" aria-label="開始">${pcTimeOptions(day.start_min)}</select>
            <span>到</span>
            <select name="end" aria-label="結束">${pcTimeOptions(day.end_min)}</select>
            <button type="submit" class="court-btn court-btn--primary">儲存</button>
        </form>
        ${practiceCalState.matchOpen ? renderMatchEditor(day) : ''}`;
}

// --- semester weeks: week 1..16, then 寒訓 / 暑訓 ----------------------------------------

function renderSemesterLine(data) {
    const sem = data.semester || {};
    if (!sem.start) return '';
    const start = new Date(`${sem.start}T00:00:00`);
    const startText = `${start.getMonth() + 1}/${start.getDate()}`;
    const now = sem.week ? `現在是${weekLabelText(sem.label)}` : `${sem.label}中`;
    const captain = isCaptainRole();
    return `
        <div class="pc-semester">
            <span class="pc-semester__now${sem.week ? '' : ' is-break'}">${escapeHtml(now)}</span>
            <span class="pc-semester__meta">第一週從 ${startText} 開始・一學期 ${sem.weeks || 16} 週${sem.configured ? '' : '（系統推測）'}</span>
            ${captain ? `<button type="button" class="link-btn" onclick="toggleWeekForm()">${practiceCalState.weekFormOpen ? '取消' : '設定第一週'}</button>` : ''}
        </div>
        ${captain && practiceCalState.weekFormOpen ? `
            <form class="pc-week-form" onsubmit="saveSemesterStart(event)">
                <label>第一週的任一天 <input type="date" name="date" required value="${escapeHtml(sem.start)}"></label>
                <button type="submit" class="court-btn court-btn--primary">儲存</button>
                <small>從那一週的星期日算第 1 週；第 ${sem.weeks || 16} 週之後的練球文標成寒訓（上學期）或暑訓（下學期）。</small>
            </form>` : ''}`;
}

function toggleWeekForm() {
    practiceCalState.weekFormOpen = !practiceCalState.weekFormOpen;
    renderPracticeCalendar();
}

async function saveSemesterStart(event) {
    event.preventDefault();
    const form = event.target;
    await withButtonLoading(form.querySelector('button[type="submit"]'), '儲存中', async () => {
        try {
            const info = await apiJson('/api/practice_calendar/semester_start', { method: 'PUT', body: { date: form.date.value } });
            practiceCalState.weekFormOpen = false;
            practiceCalState.data = {};
            await loadPracticeCalendar(practiceCalState.month);
            showToast(`已設定：第一週從 ${info.set.slice(5).replace('-', '/')} 開始`, 'success');
            if (typeof loadMemberHome === 'function') loadMemberHome({ keepFeed: false });
        } catch (error) {
            showToast(error.message, 'error');
        }
    });
}

// --- matches on the calendar (captain) ---------------------------------------------

function renderMatchEditor(day) {
    const matches = day.matches || [];
    const editing = matches.find((m) => m.id === practiceCalState.editingMatch) || null;
    const list = matches.map((m) => `
        <li class="pc-match-row${editing && editing.id === m.id ? ' is-editing' : ''}">
            <i class="fas fa-trophy"></i>
            <span class="pc-match-row__text"><strong>${escapeHtml(m.cup)}</strong>${m.time ? ` ${escapeHtml(m.time)}` : ''}${m.opponent ? ` vs ${escapeHtml(m.opponent)}` : ''}</span>
            <button type="button" class="link-btn" onclick="editCalendarMatch(${m.id})">編輯</button>
            <button type="button" class="link-btn link-btn--danger" onclick="deleteCalendarMatch(${m.id})">刪除</button>
        </li>`).join('');
    return `
        <div class="pc-matches">
            <div class="pc-matches__head"><i class="fas fa-trophy"></i> 比賽</div>
            ${list ? `<ul class="pc-match-list">${list}</ul>` : ''}
            <form class="pc-match-form" onsubmit="saveCalendarMatch(event, '${day.date}', ${editing ? editing.id : 0})">
                <input name="cup" type="text" maxlength="40" required placeholder="盃賽，例如：大電盃" aria-label="盃賽" value="${escapeHtml(editing?.cup || '')}">
                <input name="time" type="time" aria-label="比賽時間" value="${escapeHtml(editing?.time || '')}">
                <input name="opponent" type="text" maxlength="40" placeholder="對手（選填）" aria-label="對手" value="${escapeHtml(editing?.opponent || '')}">
                <button type="submit" class="court-btn court-btn--primary">${editing ? '儲存' : '新增比賽'}</button>
                ${editing ? '<button type="button" class="court-btn court-btn--ghost" onclick="editCalendarMatch(0)">取消</button>' : ''}
            </form>
            <p class="pc-matches__hint">每場比賽會有一篇比賽文，比賽前 14 天起會出現在首頁練球文下面，大家可以在那裡留言。</p>
        </div>`;
}

function toggleCalendarMatches() {
    practiceCalState.matchOpen = !practiceCalState.matchOpen;
    practiceCalState.editingMatch = 0;
    renderPracticeCalendar();
    if (practiceCalState.matchOpen) document.querySelector('.pc-match-form input[name="cup"]')?.focus();
}

function editCalendarMatch(id) {
    practiceCalState.editingMatch = id;
    renderPracticeCalendar();
    document.querySelector('.pc-match-form input[name="cup"]')?.focus();
}

async function afterMatchChange() {
    practiceCalState.editingMatch = 0;
    await loadPracticeCalendar(practiceCalState.month);
    if (typeof loadUpcomingMatchPosts === 'function') loadUpcomingMatchPosts();
}

async function saveCalendarMatch(event, date, id) {
    event.preventDefault();
    const form = event.target;
    const body = { date, cup: form.cup.value.trim(), time: form.time.value, opponent: form.opponent.value.trim() };
    await withButtonLoading(form.querySelector('button[type="submit"]'), '儲存中', async () => {
        try {
            await apiJson(id ? `/api/cup_matches/${id}` : '/api/cup_matches', { method: id ? 'PUT' : 'POST', body });
            showToast(id ? '比賽已更新' : '已標上比賽，也建立了比賽文', 'success');
            await afterMatchChange();
        } catch (error) {
            showToast(error.message, 'error');
        }
    });
}

async function deleteCalendarMatch(id) {
    if (!(await uiConfirm('刪除這場比賽？比賽文和底下的留言也會一起刪除。'))) return;
    try {
        await apiJson(`/api/cup_matches/${id}`, { method: 'DELETE' });
        showToast('已刪除', 'success');
        await afterMatchChange();
    } catch (error) {
        showToast(error.message, 'error');
    }
}

function selectPracticeDay(date) {
    practiceCalState.selected = practiceCalState.selected === date ? '' : date;
    practiceCalState.editingMatch = 0;
    practiceCalState.matchOpen = false;
    renderPracticeCalendar();
    if (practiceCalState.selected) document.getElementById('pc-editor')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function savePracticeDay(date, practice, start, end) {
    try {
        await apiJson(`/api/practice_calendar/${date}`, { method: 'PUT', body: practice ? { practice, start, end } : { practice } });
        await loadPracticeCalendar(practiceCalState.month);
        if (typeof loadMemberHome === 'function') loadMemberHome({ keepFeed: true });
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function resetPracticeMonth(month) {
    if (!(await uiConfirm('改回每週固定的練球日？這個月在日曆上的調整會清掉。', { ok: '改回固定' }))) return;
    try {
        practiceCalState.data[month] = await apiJson(`/api/practice_calendar/${month}/reset`, { method: 'POST' });
        await loadPracticeCalendar(month);
        if (typeof loadMemberHome === 'function') loadMemberHome({ keepFeed: true });
    } catch (error) {
        showToast(error.message, 'error');
    }
}
