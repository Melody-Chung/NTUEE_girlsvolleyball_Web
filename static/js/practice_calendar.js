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

// '19:00–20:30' for a friendly, '13:00' for a cup match, '' when not set
function matchTimeText(m) {
    return m.time ? `${m.time}${m.end_time ? `–${m.end_time}` : ''}` : '';
}

function matchTimeShort(m) {
    return matchTimeText(m).replace(/0?(\d+):00/g, '$1');
}

function pcSlotNames(count) {
    return count === 2 ? ['前', '後'] : Array.from({ length: count }, (_, i) => String(i + 1));
}

async function initPracticeCalendar() {
    if (!document.getElementById('practice-calendar')) return;
    practiceCalState.months = [pcMonthId(0), pcMonthId(1)];
    if (!practiceCalState.months.includes(practiceCalState.month)) practiceCalState.month = practiceCalState.months[0];
    await loadPracticeCalendar(practiceCalState.month);
    if (!currentRole()) await renderVisitorCard();
}

// ---- for people outside the team: when we practise, where, and how to reach us ----

function visitorPlaceHtml(day, slots) {
    const got = slots.map((slot) => ({ at: pcFmt(slot.start_min), courts: (day.courts[slot.key] || []).join('、') })).filter((s) => s.courts);
    if (!got.length) return '<span class="visit-day__place is-open">場地還沒定</span>';
    const same = got.length === slots.length && got.every((s) => s.courts === got[0].courts);
    return `<span class="visit-day__place">${same ? `場 ${escapeHtml(got[0].courts)}` : got.map((s) => `${s.at} 場 ${escapeHtml(s.courts)}`).join('・')}</span>`;
}

function visitorContactsHtml() {
    const c = APP_CONFIG.contacts || {};
    const links = [
        c.ig_link && ['fab fa-instagram', '用 IG 約我們', c.ig_link],
        c.captain_name && c.captain_link && ['fas fa-user', `隊長 ${c.captain_name}`, c.captain_link],
        c.vice_name && c.vice_link && ['fas fa-user', `副隊長 ${c.vice_name}`, c.vice_link],
    ].filter(Boolean);
    return links.map(([icon, text, link], i) => `<a class="court-btn${i ? '' : ' court-btn--primary'}" href="${escapeHtml(link)}" target="_blank" rel="noopener"><i class="${icon}" aria-hidden="true"></i> ${escapeHtml(text)}</a>`).join('');
}

async function renderVisitorCard() {
    const root = document.getElementById('visit-card');
    if (!root) return;
    const months = (await Promise.all(practiceCalState.months.map((m) => practiceCalState.data[m] || fetchPracticeMonth(m).catch(() => null)))).filter(Boolean);
    if (!months.length) { root.hidden = true; return; } // the calendar beside it already says what went wrong
    const now = new Date();
    const minute = now.getHours() * 60 + now.getMinutes();
    const { today, slots, default: usual } = months[0];
    const next = months.flatMap((m) => m.days).filter((d) => (d.practice || d.matches.some((m) => m.friendly)) && (d.date > today || (d.date === today && minute < d.end_min))).slice(0, 5);
    const weekdays = [...(APP_CONFIG.lottery?.practice_weekdays || [])].sort((a, b) => a - b).map((d) => PC_WEEKDAYS[(d + 1) % 7]);
    root.innerHTML = `
        <h3 class="visit__title">來跟我們打球</h3>
        <p class="visit__lead">想約友誼賽，或想來一起練球，都歡迎找我們。${weekdays.length ? `平常<b>週${weekdays.join('、')}</b> <b class="visit__time">${pcFmt(usual.start_min)}–${pcFmt(usual.end_min)}</b> 練球。` : ''}${next.some((d) => d.matches.some((m) => m.friendly)) ? '標「已約友誼賽」的時段已經有對手了。' : ''}</p>
        ${next.length ? `<h4 class="visit__label">接下來的練球</h4>
        <ul class="visit-days">${next.map((d) => `
            <li class="visit-day"><b>${shortDateLabel(d.date)}</b><span>${d.practice ? `${pcFmt(d.start_min)}–${pcFmt(d.end_min)}` : '友誼賽'}</span>${visitorPlaceHtml(d, slots)}${d.matches.some((m) => m.friendly) ? `<span class="visit-day__taken"><i class="fas fa-handshake" aria-hidden="true"></i> ${d.matches.filter((m) => m.friendly).map((m) => escapeHtml(matchTimeText(m))).join('、')} 已約友誼賽</span>` : ''}</li>`).join('')}</ul>`
        : '<p class="visit__none">最近還沒排練球，可以先傳訊息問問。</p>'}
        <div class="visit__contacts">${visitorContactsHtml()}</div>`;
}

async function fetchPracticeMonth(month) {
    practiceCalState.data[month] = await apiJson(`/api/practice_calendar?month=${month}`);
    return practiceCalState.data[month];
}

async function loadPracticeCalendar(month) {
    const root = document.getElementById('practice-calendar');
    practiceCalState.month = month;
    try {
        await fetchPracticeMonth(month);
        renderPracticeCalendar();
        if (courtStatusCache[month]) refreshCourtTableByMonth(month); // 場地 lists the practice days too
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
    const visitor = !currentRole(); // no lottery details: just when, and the court once there is one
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
        const allCourts = [...new Set(Object.values(day.courts).flat())].sort();
        const courtsHtml = visitor
            ? (day.practice && anyCourt ? `<span class="pc-court is-won">場${escapeHtml(allCourts.join('、'))}</span>` : '')
            : (day.practice || anyCourt ? courts : '');
        const matches = day.matches || [];
        const classes = ['pc-day', matches.length ? 'has-match' : '', matches.length && matches.every((m) => m.friendly) ? 'is-friendly' : '',
            day.practice ? 'is-practice' : 'is-off',
            day.date === data.today ? 'is-today' : '',
            day.date < data.today ? 'is-past' : '',
            day.date === practiceCalState.selected ? 'is-selected' : '',
            !visitor && !day.practice && anyCourt ? 'has-spare-court' : ''].filter(Boolean).join(' ');
        const weekday = PC_WEEKDAYS[new Date(`${day.date}T00:00:00`).getDay()];
        const matchText = matches.map((m) => `${m.friendly ? '' : '比賽 '}${m.time ? `${matchTimeText(m)} ` : ''}${m.cup}${m.opponent ? ` vs ${m.opponent}` : ''}`).join('、');
        const label = `${Number(day.date.slice(5, 7))}/${dayNum}（${weekday}）${day.practice ? `練球 ${pcFmt(day.start_min)}–${pcFmt(day.end_min)}` : '不練'}${matchText ? `・${matchText}` : ''}`;
        const inner = `
            <span class="pc-day__num">${dayNum}</span>
            ${day.practice ? `<span class="pc-day__time">${pcShort(day.start_min)}–${pcShort(day.end_min)}</span>` : ''}
            ${courtsHtml ? `<span class="pc-day__courts">${courtsHtml}</span>` : ''}
            ${matches.map((m) => `<span class="pc-match${m.friendly ? ' pc-match--friendly' : ''}" title="${escapeHtml(`${m.time ? `${matchTimeText(m)} ` : ''}${m.cup}${m.opponent ? ` vs ${m.opponent}` : ''}`)}"><i class="fas ${m.friendly ? 'fa-handshake' : 'fa-trophy'}"></i>${escapeHtml(m.cup)}${m.friendly ? `<small>${escapeHtml(matchTimeShort(m)).replace('–', '–<wbr>')}</small>` : ''}</span>`).join('')}`;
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
                <p class="pc-sub">${practiceCount ? `這個月練 ${practiceCount} 次` : '這個月還沒排練球'}${data.configured ? '' : '（依每週固定練球日）'}${mismatch && !visitor ? `・<strong>${mismatch} 天場單還沒抽到場</strong>` : ''}</p>
                ${visitor ? '' : renderSemesterLine(data)}
            </div>
            <div class="pc-tabs" role="tablist" aria-label="月份">${tabs}</div>
        </div>
        <div class="pc-legend">
            <span><i class="pc-key pc-key--practice"></i>練球</span>
            ${visitor ? '<span><i class="pc-key pc-key--court"></i>已經有場</span>' : `<span><i class="pc-key pc-key--court"></i>場單抽到的場（${names.join('／')}）</span>
            <span><i class="pc-key pc-key--spare"></i>有場但沒排練球</span>`}
            <span><i class="pc-key pc-key--match"></i>比賽</span>
            <span><i class="pc-key pc-key--friendly"></i>${visitor ? '已約友誼賽' : '友誼賽'}</span>
            ${editable ? '<span class="pc-legend__hint"><i class="fas fa-hand-pointer"></i> 點日期排練球、標比賽和友誼賽</span>' : ''}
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
        <button type="button" class="pc-seg__btn pc-match-toggle${practiceCalState.matchOpen ? ' is-open' : ''}" aria-expanded="${practiceCalState.matchOpen}" onclick="toggleCalendarMatches()"><i class="fas fa-trophy"></i> 比賽・友誼賽${(day.matches || []).length ? `<span class="pc-match-toggle__count">${day.matches.length}</span>` : ''}<i class="fas fa-chevron-${practiceCalState.matchOpen ? 'up' : 'down'}"></i></button>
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
    const friendly = editing ? Boolean(editing.friendly) : day.practice; // friendlies are mostly played during practice
    const minutes = (text) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3));
    const from = editing?.friendly ? minutes(editing.time) : day.start_min;
    const to = editing?.friendly ? minutes(editing.end_time) : Math.min(from + 120, 24 * 60);
    const list = matches.map((m) => `
        <li class="pc-match-row${m.friendly ? ' pc-match-row--friendly' : ''}${editing && editing.id === m.id ? ' is-editing' : ''}">
            <i class="fas ${m.friendly ? 'fa-handshake' : 'fa-trophy'}"></i>
            <span class="pc-match-row__text"><strong>${escapeHtml(m.cup)}</strong>${m.time ? ` ${escapeHtml(matchTimeText(m))}` : ''}${m.opponent ? ` vs ${escapeHtml(m.opponent)}` : ''}</span>
            <button type="button" class="link-btn" onclick="editCalendarMatch(${m.id})">編輯</button>
            <button type="button" class="link-btn link-btn--danger" onclick="deleteCalendarMatch(${m.id})">刪除</button>
        </li>`).join('');
    return `
        <div class="pc-matches">
            ${list ? `<ul class="pc-match-list">${list}</ul>` : ''}
            <form class="pc-match-form" onsubmit="saveCalendarMatch(event, '${day.date}', ${editing ? editing.id : 0})">
                <div class="pc-seg pc-match-kind" role="radiogroup" aria-label="種類">
                    ${[[true, '友誼賽'], [false, '盃賽']].map(([value, text]) => `<button type="button" role="radio" aria-checked="${friendly === value}" class="pc-seg__btn${friendly === value ? ' is-active' : ''}" onclick="pickMatchKind(this, ${value})">${text}</button>`).join('')}
                </div>
                <input name="cup" type="text" maxlength="40" ${friendly ? 'hidden' : 'required'} placeholder="盃賽，例如：大電盃" aria-label="盃賽" value="${escapeHtml(editing && !editing.friendly ? editing.cup : '')}">
                <input name="time" type="time" ${friendly ? 'hidden' : ''} aria-label="比賽時間" value="${escapeHtml(editing && !editing.friendly ? editing.time : '')}">
                <span class="pc-match-span" ${friendly ? '' : 'hidden'}>
                    <select name="from" aria-label="友誼賽開始">${pcTimeOptions(from)}</select><span>到</span><select name="to" aria-label="友誼賽結束">${pcTimeOptions(to)}</select>
                </span>
                <input name="opponent" type="text" maxlength="40" placeholder="對手（選填）" aria-label="對手" value="${escapeHtml(editing?.opponent || '')}">
                <button type="submit" class="court-btn court-btn--primary">${editing ? '儲存' : '新增'}</button>
                ${editing ? '<button type="button" class="court-btn court-btn--ghost" onclick="editCalendarMatch(0)">取消</button>' : ''}
            </form>
            <p class="pc-matches__hint">訪客會看到哪個時段已經約了友誼賽，不會重複來約。每場都有一篇比賽文，前 14 天起出現在首頁練球文下面，大家可以在那裡留言。</p>
        </div>`;
}

function pickMatchKind(button, friendly) {
    button.parentElement.querySelectorAll('button').forEach((b) => {
        b.classList.toggle('is-active', b === button);
        b.setAttribute('aria-checked', String(b === button));
    });
    const cup = button.closest('form').cup;
    cup.hidden = friendly;
    cup.required = !friendly;
    button.closest('form').time.hidden = friendly;
    button.closest('form').querySelector('.pc-match-span').hidden = !friendly;
    (friendly ? button.closest('form').opponent : cup).focus();
}

function focusMatchForm() {
    focusField(`.pc-match-form input[name="${document.querySelector('.pc-match-form input[name="cup"]')?.hidden ? 'opponent' : 'cup'}"]`);
}

function toggleCalendarMatches() {
    practiceCalState.matchOpen = !practiceCalState.matchOpen;
    practiceCalState.editingMatch = 0;
    renderPracticeCalendar();
    if (practiceCalState.matchOpen) focusMatchForm();
}

function editCalendarMatch(id) {
    practiceCalState.editingMatch = id;
    renderPracticeCalendar();
    focusMatchForm();
}

async function afterMatchChange() {
    practiceCalState.editingMatch = 0;
    await loadPracticeCalendar(practiceCalState.month);
    if (typeof loadUpcomingMatchPosts === 'function') loadUpcomingMatchPosts();
}

async function saveCalendarMatch(event, date, id) {
    event.preventDefault();
    const form = event.target;
    const friendly = form.cup.hidden;
    const body = { date, friendly, cup: form.cup.value.trim(), time: friendly ? form.from.value : form.time.value, end_time: friendly ? form.to.value : '', opponent: form.opponent.value.trim() };
    const send = (extra) => apiJson(id ? `/api/cup_matches/${id}` : '/api/cup_matches', { method: id ? 'PUT' : 'POST', body: { ...body, ...extra } });
    await withButtonLoading(form.querySelector('button[type="submit"]'), '儲存中', async () => {
        try {
            try {
                await send();
            } catch (error) {
                if (error.payload?.code !== 'friendly_taken') throw error;
                if (!(await uiConfirm(`${error.message}還要再加一場嗎？`, { ok: '再加一場' }))) { await afterMatchChange(); return; }
                await send({ again: true });
            }
            showToast(id ? '已更新' : `已標上${friendly ? '友誼賽' : '比賽'}，也建立了比賽文`, 'success');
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
