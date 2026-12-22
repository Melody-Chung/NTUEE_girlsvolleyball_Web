// Personal home panel (logged-in members). The practice card is the day's 練球文 itself, pinned at
// the top of the feed (posts.js): date picker, courts, menu and the leave / "I'm coming" form, with
// leaves as its comments. Plus the captain's headcount timeline.

const memberHomeState = {
    attendance: [],
    upcoming: [],
    selectedDate: '',
    practicePost: null,
    matchPosts: [],      // [{match, post}] from 14 days before each match
    courtSummary: [],
    leaveOpen: false,
    draft: null,
    menu: null,
    roster: null,
    loading: false,
};

const MH_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const MH_TIME_STEP = 10; // minutes

// 24-hour options every MH_TIME_STEP minutes; presets that fall between steps get their own option.
function mhTimeOptions(from, to, selected) {
    const values = new Set();
    for (let t = from; t <= to; t += MH_TIME_STEP) values.add(t);
    values.add(selected);
    return [...values].sort((a, b) => a - b)
        .map((t) => `<option value="${mhFmt(t)}" ${t === selected ? 'selected' : ''}>${mhFmt(t)}</option>`).join('');
}

function mhSetSelectTime(select, minutes) {
    const value = mhFmt(minutes);
    if (![...select.options].some((option) => option.value === value)) {
        select.add(new Option(value, value));
        [...select.options].sort((a, b) => mhToMin(a.value) - mhToMin(b.value)).forEach((option) => select.add(option));
    }
    select.value = value;
}

// ---- small helpers -----------------------------------------------------------
function mhIsoDate(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function mhParse(iso) {
    return new Date(`${iso}T00:00:00`);
}

function mhDateLabel(iso) {
    const dateObj = mhParse(iso);
    return `${dateObj.getMonth() + 1}/${dateObj.getDate()} (${MH_WEEKDAYS[dateObj.getDay()]})`;
}

function mhFmt(minutes) {
    const m = Math.round(Number(minutes) || 0);
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

function mhToMin(value) {
    const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function mhRange(row) {
    return `${mhFmt(row.start_min)}–${mhFmt(row.end_min)}`;
}

function mhMemberType() {
    return AppSession.user?.member_type === 'retired' ? 'retired' : 'active';
}

function mhSlots() {
    return configSlots().map((slot) => ({
        ...slot,
        start_min: Number(slot.start_hour) * 60,
        end_min: Number(slot.end_hour) * 60,
    }));
}

// Practice time of the date picked in the leave form (from the practice calendar).
function mhWindow(dateIso = memberHomeState.selectedDate) {
    const day = memberHomeState.upcoming.find((d) => d.date === dateIso);
    if (day) return { start: day.start_min, end: day.end_min };
    const slots = mhSlots();
    if (!slots.length) return { start: 18 * 60, end: 22 * 60 };
    return { start: Math.min(...slots.map((s) => s.start_min)), end: Math.max(...slots.map((s) => s.end_min)) };
}

function mhDaysUntil(iso) {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    return Math.round((mhParse(iso) - start) / 86400000);
}

function mhRelative(iso) {
    const days = mhDaysUntil(iso);
    if (days === 0) return '今天';
    if (days === 1) return '明天';
    if (days === 2) return '後天';
    return `${days} 天後`;
}

function mhMyRecords() {
    const me = getCurrentUsername();
    return (memberHomeState.attendance || []).filter((row) => row.username === me);
}

function mhOverlaps(row, start, end) {
    return row.start_min < end && row.end_min > start;
}

async function mhCourtSummary(dateIso) {
    try {
        await loadCourtMonthRows(dateIso.slice(0, 7));
        return getPracticeCourtSummary(dateIso);
    } catch (error) {
        console.warn('court status unavailable', error);
        return configSlots().map((slot) => ({ key: slot.key, label: slot.label, value: '—', hasCourt: false, unknown: true }));
    }
}

// ---- load + render -----------------------------------------------------------
// The practice card IS the day's 練球文: posts.js renders it pinned at the top of the feed and asks
// mhPracticeContent() for its body (date picker, courts, menu, leave form). Leaves become its comments.
async function loadMemberHome({ keepFeed = false } = {}) {
    const root = document.getElementById('member-home');
    if (!root || !currentRole() || memberHomeState.loading) return;
    memberHomeState.loading = true;
    renderMemberGreeting();
    if (typeof renderHomeComposer === 'function' && !document.querySelector('#mh-compose form')) renderHomeComposer();
    try {
        const feed = keepFeed ? null : loadHomeFeed();
        const [attendance, menu, upcoming] = await Promise.all([
            apiJson('/api/attendance').catch(() => []),
            apiJson('/api/practice_menu').catch(() => null),
            apiJson('/api/practice_calendar/upcoming').catch(() => []),
        ]);
        memberHomeState.attendance = attendance;
        memberHomeState.menu = menu;
        // only practices whose 練球文 is out (7 days before; 寒訓 / 暑訓 right away) can be picked
        memberHomeState.upcoming = upcoming.filter((d) => d.published !== false);
        memberHomeState.nextUnpublished = upcoming.find((d) => d.published === false) || null;
        const dates = memberHomeState.upcoming.map((d) => d.date);
        if (!dates.includes(memberHomeState.selectedDate)) memberHomeState.selectedDate = dates[0] || '';
        renderMemberGreeting();
        await Promise.all([loadPracticePost(), loadUpcomingMatchPosts({ render: false }), feed]);
        if (typeof renderHomeFeed === 'function') renderHomeFeed();
        if (isCaptainRole()) loadAttendanceRoster();
    } finally {
        memberHomeState.loading = false;
    }
}

function renderMemberGreeting() {
    const greeting = document.getElementById('mh-greeting');
    if (!greeting) return;
    const type = mhMemberType();
    greeting.innerHTML = `
        <span class="mh-greeting__hi">嗨，${nameTag(getCurrentUsername())}</span>
        ${type === 'retired' ? '<span class="mh-type-chip mh-type-chip--retired">退休隊員</span>' : ''}`;
}

// Fetch (or create) the 練球文 of the selected date, then redraw the feed with it pinned on top.
async function loadPracticePost() {
    const day = memberHomeState.selectedDate;
    if (!day) {
        memberHomeState.practicePost = null;
    } else {
        const [data, summary] = await Promise.all([
            apiJson(`/api/posts/next_practice?date=${encodeURIComponent(day)}`).catch(() => null),
            mhCourtSummary(day),
        ]);
        if (day !== memberHomeState.selectedDate) return; // another date was picked meanwhile
        memberHomeState.practicePost = data?.post || null;
        memberHomeState.courtSummary = summary;
    }
    if (typeof renderHomeFeed === 'function') renderHomeFeed();
}

// Match posts shown under the 練球文 from 14 days before the match.
async function loadUpcomingMatchPosts({ render = true } = {}) {
    if (!currentRole()) return;
    memberHomeState.matchPosts = await apiJson('/api/posts/upcoming_matches').catch(() => []);
    if (render && typeof renderHomeFeed === 'function') renderHomeFeed();
}

function mhMatchPosts() {
    return memberHomeState.matchPosts.map((item) => item.post).filter(Boolean);
}

function mhPinnedPost() {
    return memberHomeState.practicePost;
}

function mhIsPinned(post) {
    return Boolean(post && memberHomeState.practicePost && post.id === memberHomeState.practicePost.id);
}

// Pick another date in the card -> show that day's 練球文 (created if it doesn't exist yet).
async function changeMhDate(value) {
    if (!value || value === memberHomeState.selectedDate) return;
    memberHomeState.selectedDate = value;
    memberHomeState.leaveOpen = false;
    memberHomeState.draft = null;
    await loadPracticePost();
    if (isCaptainRole()) loadAttendanceRoster(value);
}

function mhDateOptions() {
    const dates = memberHomeState.upcoming.map((d) => d.date);
    const first = mhWindow(dates[0]);
    const mineDates = new Set(mhMyRecords().map((row) => row.date));
    const retired = mhMemberType() === 'retired';
    return dates.map((iso) => {
        const w = mhWindow(iso);
        const time = w.start === first.start && w.end === first.end ? '' : `（${mhFmt(w.start)}–${mhFmt(w.end)}）`;
        const mark = mineDates.has(iso) ? (retired ? '・已登記' : '・已請假') : '';
        return `<option value="${iso}" ${iso === memberHomeState.selectedDate ? 'selected' : ''}>${escapeHtml(mhDateLabel(iso))}・${escapeHtml(mhRelative(iso))}${time}${mark}</option>`;
    }).join('') + (memberHomeState.nextUnpublished
        ? `<option disabled>${escapeHtml(mhDateLabel(memberHomeState.nextUnpublished.date))}・${escapeHtml(mhPublishText(memberHomeState.nextUnpublished))}</option>` : '');
}

// "1/5 發文" for a practice whose 練球文 isn't out yet.
function mhPublishText(day) {
    const d = new Date(`${day.publish_on}T00:00:00`);
    return `練球文 ${d.getMonth() + 1}/${d.getDate()} 發，發了才能請假`;
}

// No 練球文 is out yet: say when the next one comes.
function mhNoPracticeCard() {
    const next = memberHomeState.nextUnpublished;
    if (!next) return '';
    return `
        <article class="card mh-next-post">
            <i class="far fa-calendar-alt"></i>
            <div><strong>下一次練球 ${escapeHtml(mhDateLabel(next.date))}</strong>
            <p>${escapeHtml(mhPublishText(next))}。每週六會發下週（日到六）的練球文。</p></div>
        </article>`;
}

// Body of the pinned 練球文.
function mhPracticeContent(post) {
    const day = memberHomeState.selectedDate;
    const win = mhWindow(day);
    const retired = mhMemberType() === 'retired';
    const summary = memberHomeState.courtSummary || [];
    const anyCourt = summary.some((slot) => slot.hasCourt);
    // One column per half: its time and court on top, that half's planned menu below.
    // (The menu is planned for the next practice only.)
    const isNext = day === memberHomeState.upcoming[0]?.date;
    const menu = memberHomeState.menu || {};
    const halves = [menu.first_half || [], menu.second_half || []];
    const hasMenu = isNext && halves.some((items) => items.length);
    const columns = summary.map((slot, index) => {
        const items = halves[index] || [];
        const list = !isNext ? '' : (items.length
            ? `<ol class="pp-half__menu">${items.map((item) => `<li>${escapeHtml(item.name || item)}</li>`).join('')}</ol>`
            : '<p class="strategy-note pp-half__empty">尚未排菜單</p>');
        return `
            <div class="pp-half ${slot.hasCourt ? 'is-on' : ''}">
                <div class="pp-half__head">
                    <span class="pp-half__name">${escapeHtml(slotHalfLabel(slot.key) || slot.label)}</span>
                    <span class="pp-half__time">${escapeHtml(slot.label)}</span>
                    <span class="pp-half__court">${slot.unknown ? '未知' : (slot.hasCourt ? escapeHtml(slot.value) : '沒場')}</span>
                </div>
                ${list}
            </div>`;
    }).join('');
    const menuNote = isNext
        ? `<div class="pp-menu__head">預計菜單${menu.updated_at ? `<small>${shortDateLabel(String(menu.updated_at).slice(0, 10))}更新</small>` : ''}${hasMenu ? '' : '<small>隊長還沒排這次的菜單</small>'}</div>`
        : '';

    const mine = mhMyRecords().filter((row) => row.date === day).sort((a, b) => a.start_min - b.start_min);
    const mineHtml = mine.map((row) => `
        <span class="pp-mine ${retired ? 'pp-mine--attend' : ''}">${retired ? '你會來' : '你請假'} ${escapeHtml(mhRange(row))}${row.reason ? `・${escapeHtml(row.reason)}` : ''}${row.private ? ' <i class="fas fa-lock" title="只有隊長看得到原因"></i>' : ''}
            <button type="button" class="link-btn" onclick="cancelAttendance(${Number(row.id)})">取消</button></span>`).join('');
    const open = memberHomeState.leaveOpen;
    return `
        <div class="pp">
            <div class="pp__top">
                ${practiceWeekBadge(post) ? `<span class="pp__week">${practiceWeekBadge(post)}</span>` : `<h5 class="fb-post__title">${escapeHtml(post.title || '')}</h5>`}
                <select class="pp__date" onchange="changeMhDate(this.value)" aria-label="選練球日期">${mhDateOptions()}</select>
                <span class="pp__hours">${mhFmt(win.start)}–${mhFmt(win.end)}</span>
                <span class="mh-chip ${anyCourt ? 'mh-chip--good' : 'mh-chip--muted'}">${anyCourt ? '有場' : '目前沒場'}</span>
            </div>
            <div class="pp__leave${open ? ' is-open' : ''}">
                <div class="pp__leave-bar">
                    ${mineHtml || `<span class="pp__leave-hint">${retired ? '會來的話登記一下，隊長好排人數。' : '會到不用登記，不能來再請假。'}</span>`}
                    <button type="button" class="court-btn ${open ? '' : (mine.length ? '' : 'court-btn--primary')} pp__leave-toggle" aria-expanded="${open}" onclick="toggleMhLeave()">${open ? '收起' : (mine.length ? '修改' : (retired ? '我會來' : '請假'))}</button>
                </div>
                ${open ? mhLeaveForm(day, retired) : ''}
            </div>
            ${menuNote}
            <div class="pp-halves">${columns}</div>
            ${isCaptainRole() ? '<div class="pp-roster" id="mh-roster"><p class="strategy-note">出席人數載入中…</p></div>' : ''}
        </div>`;
}

function toggleMhLeave() {
    memberHomeState.leaveOpen = !memberHomeState.leaveOpen;
    // open with the current leave of that day filled in: changing it replaces it on the server
    const mine = mhMyRecords().filter((row) => row.date === memberHomeState.selectedDate);
    memberHomeState.draft = memberHomeState.leaveOpen && mine.length
        ? { start: mhFmt(mine[0].start_min), end: mhFmt(mine[0].end_min), reason: mine[0].reason || '', private: Boolean(mine[0].private) }
        : null;
    mhRerenderPinned();
    if (memberHomeState.leaveOpen) focusField('#mh-reason');
}

function mhRerenderPinned() {
    const post = memberHomeState.practicePost;
    if (post && typeof updatePostEverywhere === 'function') updatePostEverywhere(post);
}

// Keep what was typed in the leave form when the pinned post re-renders (e.g. a new comment).
function mhSaveDraft() {
    const start = document.getElementById('mh-start');
    if (!start) return;
    memberHomeState.draft = {
        start: start.value,
        end: document.getElementById('mh-end')?.value,
        reason: document.getElementById('mh-reason')?.value || '',
        private: document.getElementById('mh-private')?.checked || false,
    };
}

function mhAfterRender() {
    // captain: the headcount block lives inside the pinned post, redraw it from the cached roster
    const roster = memberHomeState.roster;
    if (roster && roster.date === memberHomeState.selectedDate && document.getElementById('mh-roster')) renderAttendanceRoster(roster);
    const draft = memberHomeState.draft;
    if (draft && document.getElementById('mh-start')) {
        mhSetSelectTime(document.getElementById('mh-start'), mhToMin(draft.start));
        mhSetSelectTime(document.getElementById('mh-end'), mhToMin(draft.end));
        document.getElementById('mh-reason').value = draft.reason;
        const box = document.getElementById('mh-private');
        if (box) box.checked = draft.private;
    }
    updateMhRangePreview();
}

// ---- leave / "I'm coming" form with free time range ------------------------------
// Main choices (whole practice / one half) and quick adjustments (late / leave early).
function mhPresets(retired) {
    const win = mhWindow();
    const main = [{ label: '整場', start: win.start, end: win.end }];
    mhSlots().forEach((slot) => main.push({ label: slotHalfLabel(slot.key) || slot.label, start: slot.start_min, end: slot.end_min }));
    const quick = retired
        ? [{ group: '最後', label: '30 分', start: win.end - 30, end: win.end }]
        : [
            { group: '晚到', label: '30 分', start: win.start, end: win.start + 30 },
            { group: '晚到', label: '1 小時', start: win.start, end: win.start + 60 },
            { group: '早退', label: '30 分', start: win.end - 30, end: win.end },
        ];
    return { main, quick };
}

function mhPresetButton(preset, cls) {
    return `<button type="button" class="mh-preset ${cls}" data-start="${preset.start}" data-end="${preset.end}" onclick="applyMhPreset(this)">${escapeHtml(preset.label)}</button>`;
}

function mhLeaveForm(day, retired) {
    const win = mhWindow(day);
    const { main, quick } = mhPresets(retired);
    const groups = [];
    quick.forEach((preset) => {
        const last = groups[groups.length - 1];
        if (last && last.name === preset.group) last.items.push(preset);
        else groups.push({ name: preset.group, items: [preset] });
    });
    const quickHtml = groups.map((g) => `<span class="pp-quick"><small>${escapeHtml(g.name)}</small>${g.items.map((p) => mhPresetButton(p, 'pp-quick__btn')).join('')}</span>`).join('');
    const ticks = mhSlots().map((slot) => `<span style="left:${((slot.start_min - win.start) / (win.end - win.start)) * 100}%">${escapeHtml(slotHalfLabel(slot.key) || '')}</span>`).join('');
    return `
        <form class="pp__form" onsubmit="submitAttendance(event)">
            <div class="pp__row">
                <span class="pp__label">${retired ? '會來' : '不在'}</span>
                <div class="pp__presets">
                    <div class="pp-seg" role="group" aria-label="時段">${main.map((p) => mhPresetButton(p, 'pp-seg__btn')).join('')}</div>
                    ${quickHtml}
                </div>
            </div>
            <div class="pp__row">
                <span class="pp__label">時間</span>
                <div class="pp__time">
                    <div class="mh-time-row">
                        <select id="mh-start" onchange="updateMhRangePreview()" aria-label="開始時間">${mhTimeOptions(win.start, win.end - MH_TIME_STEP, win.start)}</select>
                        <span>到</span>
                        <select id="mh-end" onchange="updateMhRangePreview()" aria-label="結束時間">${mhTimeOptions(win.start + MH_TIME_STEP, win.end, win.end)}</select>
                    </div>
                    <div class="mh-range-preview" aria-hidden="true">
                        <div class="mh-range-preview__track pp-track${retired ? '' : ' pp-track--present'}"><div class="mh-range-preview__fill mh-range-preview__fill--${retired ? 'attend' : 'absent'}" id="mh-range-fill"></div></div>
                        <div class="mh-range-preview__ticks">${ticks}<span style="left:100%"></span></div>
                        <div class="mh-range-preview__labels"><span>${mhFmt(win.start)}</span><span id="mh-range-text"></span><span>${mhFmt(win.end)}</span></div>
                    </div>
                </div>
            </div>
            <div class="pp__row pp__row--legend">
                <span></span>
                <div class="pp-legend"><span><i class="pp-key pp-key--present"></i>會在</span>${retired ? '<span><i class="pp-key pp-key--off"></i>不會來</span>' : '<span><i class="pp-key pp-key--absent"></i>不在</span>'}</div>
            </div>
            <div class="pp__row">
                <label class="pp__label" for="mh-reason">${retired ? '備註' : '原因'}</label>
                <input type="text" id="mh-reason" class="pp__reason" maxlength="200" placeholder="${retired ? '選填，例如：會帶飲料' : '例如：期中考、實驗課晚下課'}" ${retired ? '' : 'required'}>
            </div>
            <div class="pp__form-bar">
                ${retired ? '<span class="strategy-note">退休隊員預設不會來，登記後隊長就知道你會來。</span>' : '<label class="mh-check"><input type="checkbox" id="mh-private"> 原因只讓隊長看到</label>'}
                <button type="submit" class="court-btn court-btn--primary">${retired ? '登記會來' : '送出請假'}</button>
            </div>
        </form>`;
}

function applyMhPreset(button) {
    mhSetSelectTime(document.getElementById('mh-start'), Number(button.dataset.start));
    mhSetSelectTime(document.getElementById('mh-end'), Number(button.dataset.end));
    updateMhRangePreview();
}

function updateMhRangePreview() {
    const win = mhWindow();
    const start = mhToMin(document.getElementById('mh-start')?.value);
    const end = mhToMin(document.getElementById('mh-end')?.value);
    const fill = document.getElementById('mh-range-fill');
    const text = document.getElementById('mh-range-text');
    if (!fill || !text) return;
    const valid = start !== null && end !== null && end > start;
    const span = win.end - win.start;
    const left = valid ? Math.max(0, (start - win.start) / span) : 0;
    const right = valid ? Math.min(1, (end - win.start) / span) : 0;
    fill.style.left = `${left * 100}%`;
    fill.style.width = `${Math.max(0, right - left) * 100}%`;
    text.textContent = valid ? `${mhFmt(start)}–${mhFmt(end)}（${end - start} 分鐘）` : '結束要晚於開始';
    text.classList.toggle('is-invalid', !valid);
    document.querySelectorAll('.mh-preset').forEach((btn) => {
        btn.classList.toggle('is-active', Number(btn.dataset.start) === start && Number(btn.dataset.end) === end);
    });
}

async function submitAttendance(event) {
    event.preventDefault();
    const date = memberHomeState.selectedDate;
    const start = document.getElementById('mh-start').value;
    const end = document.getElementById('mh-end').value;
    const reason = document.getElementById('mh-reason').value.trim();
    const isPrivate = document.getElementById('mh-private')?.checked || false;
    if (!date) return showToast('請選擇日期。', 'error');
    if (!(mhToMin(end) > mhToMin(start))) return showToast('結束時間要晚於開始時間。', 'error');
    const button = event.target.querySelector('button[type="submit"]');
    await withButtonLoading(button, '送出中', async () => {
        try {
            await apiJson('/api/attendance', { method: 'POST', body: { date, start, end, reason, private: isPrivate } });
            showToast(mhMemberType() === 'retired' ? '已登記，留言在這篇底下了！' : '已送出請假，留言在這篇底下了。', 'success');
            memberHomeState.leaveOpen = false;
            memberHomeState.draft = null;
            await loadMemberHome({ keepFeed: true });
        } catch (error) {
            showToast(error.message || '登記失敗。', 'error');
        }
    });
}

async function cancelAttendance(recordId) {
    if (!(await uiConfirm('取消這筆登記？', { ok: '取消登記', cancel: '保留', danger: true }))) return;
    try {
        await apiJson(`/api/attendance/${recordId}`, { method: 'DELETE' });
        await loadMemberHome({ keepFeed: true });
    } catch (error) {
        showToast(error.message || '取消失敗。', 'error');
    }
}

// ---- captain: headcount timeline ----------------------------------------------
// Headcount at minute t = active members not on leave at t + retired members who said they come at t.
function mhHeadcountAt(roster, t) {
    let count = 0;
    const absent = [];
    const retired = [];
    roster.members.forEach((member) => {
        const hit = member.ranges.find((range) => range.start_min <= t && t < range.end_min);
        if (member.member_type === 'retired') {
            if (hit) { count += 1; retired.push(member.username); }
        } else if (hit) {
            absent.push({ username: member.username, reason: hit.reason });
        } else {
            count += 1;
        }
    });
    return { count, absent, retired };
}

// Step function: the count only changes at range edges.
function mhHeadcountSteps(roster) {
    const { start_min: start, end_min: end } = roster.window;
    const edges = new Set([start, end]);
    roster.members.forEach((member) => member.ranges.forEach((range) => {
        if (range.start_min > start && range.start_min < end) edges.add(range.start_min);
        if (range.end_min > start && range.end_min < end) edges.add(range.end_min);
    }));
    const points = [...edges].sort((a, b) => a - b);
    const steps = [];
    for (let i = 0; i < points.length - 1; i += 1) {
        steps.push({ from: points[i], to: points[i + 1], ...mhHeadcountAt(roster, points[i]) });
    }
    return steps;
}

async function loadAttendanceRoster(dateIso) {
    const box = document.getElementById('mh-roster');
    if (!box || !isCaptainRole()) return;
    const day = dateIso || memberHomeState.selectedDate || mhIsoDate(new Date());
    try {
        const roster = await apiJson(`/api/attendance/roster?date=${encodeURIComponent(day)}`);
        if (day !== memberHomeState.selectedDate) return; // another date was picked meanwhile
        memberHomeState.roster = roster;
        if (document.getElementById('mh-roster')) renderAttendanceRoster(roster);
    } catch (error) {
        const current = document.getElementById('mh-roster');
        if (current) current.innerHTML = `<p class="strategy-note">名單載入失敗：${escapeHtml(error.message || '')}</p>`;
    }
}

function renderAttendanceRoster(roster) {
    const box = document.getElementById('mh-roster');
    const steps = mhHeadcountSteps(roster);
    const activeTotal = roster.members.filter((m) => m.member_type !== 'retired').length;
    const peak = Math.max(1, activeTotal, ...steps.map((s) => s.count));
    const minStep = steps.reduce((best, s) => (!best || s.count < best.count ? s : best), null);
    const maxStep = steps.reduce((best, s) => (!best || s.count > best.count ? s : best), null);
    const slotSummary = roster.slots.map((slot) => {
        const inside = steps.filter((s) => s.from < slot.end_min && s.to > slot.start_min);
        const low = inside.length ? Math.min(...inside.map((s) => s.count)) : 0;
        return `${escapeHtml(slotHalfLabel(slot.key) || slot.label)} <b>${low}</b>`;
    }).join('・');
    const lowest = minStep && maxStep && minStep.count !== maxStep.count
        ? `・最少 <b>${minStep.count}</b>（${mhFmt(minStep.from)}–${mhFmt(minStep.to)}）` : '';

    // compact: one summary line + who is away; the chart and table fold away
    box.innerHTML = `
        <div class="pp-roster__head">
            <h4 class="mh-card-title">出席 <small>只有隊長看得到</small></h4>
            <span class="pp-roster__sum">${slotSummary} 人${lowest}</span>
        </div>
        <div class="mh-chart" id="mh-chart">${mhHeadcountSvg(roster, steps, peak, box.clientWidth)}<div class="mh-chart__tip" id="mh-chart-tip" hidden></div></div>
        ${mhPeopleTimeline(roster)}
        <details class="pp-roster__more">
            <summary>表格・說明</summary>
            ${mhStepsTable(steps)}
            <p class="strategy-note">現役隊員沒請假的時間都算在場；退休隊員只算自己登記會來的時間。隊員身分可以在「設定 → 帳號」調整。</p>
        </details>`;
    mhBindChartHover(roster);
}

const MH_CHART_H = 150; // short: the chart sits inside the pinned 練球文

function mhHeadcountSvg(roster, steps, peak, width) {
    // drawn as wide as it is shown, so the numbers keep their size on a phone
    const W = Math.min(720, Math.max(280, Math.round(width) || 720)); const H = MH_CHART_H;
    const pad = { l: 34, r: 18, t: 26, b: 26 };
    const { start_min: start, end_min: end } = roster.window;
    const x = (t) => pad.l + ((t - start) / (end - start)) * (W - pad.l - pad.r);
    const y = (v) => H - pad.b - (v / peak) * (H - pad.t - pad.b);
    let line = '';
    steps.forEach((s, i) => {
        line += `${i === 0 ? 'M' : 'L'}${x(s.from).toFixed(1)},${y(s.count).toFixed(1)} L${x(s.to).toFixed(1)},${y(s.count).toFixed(1)} `;
    });
    const area = steps.length ? `${line} L${x(end).toFixed(1)},${y(0)} L${x(start).toFixed(1)},${y(0)} Z` : '';
    const tickStep = peak <= 6 ? 1 : peak <= 12 ? 2 : 5;
    let grid = '';
    for (let v = 0; v <= peak; v += tickStep) {
        grid += `<line class="mh-chart__grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>`;
        grid += `<text class="mh-chart__axis" x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
    }
    let hours = '';
    for (let t = Math.ceil(start / 30) * 30; t <= end; t += 30) {
        const major = t % 60 === 0;
        hours += `<text class="mh-chart__axis" x="${x(t)}" y="${H - 8}" text-anchor="middle">${major ? mhFmt(t) : ''}</text>`;
        if (!major) hours += `<line class="mh-chart__tick" x1="${x(t)}" x2="${x(t)}" y1="${H - pad.b}" y2="${H - pad.b + 4}"/>`;
    }
    const slotMarks = roster.slots.map((slot, index) => `
        ${index > 0 ? `<line class="mh-chart__divider" x1="${x(slot.start_min)}" x2="${x(slot.start_min)}" y1="${pad.t - 10}" y2="${H - pad.b}"/>` : ''}
        <text class="mh-chart__slot" x="${(x(slot.start_min) + x(slot.end_min)) / 2}" y="${pad.t - 12}" text-anchor="middle">${escapeHtml(slotHalfLabel(slot.key) || slot.label)}</text>`).join('');
    return `
        <svg viewBox="0 0 ${W} ${H}" class="mh-chart__svg" role="img" aria-label="出席人數隨時間變化">
            ${grid}${hours}${slotMarks}
            <path class="mh-chart__area" d="${area}"/>
            <path class="mh-chart__line" d="${line}"/>
            <line class="mh-chart__cross" id="mh-cross" x1="0" x2="0" y1="${pad.t - 4}" y2="${H - pad.b}" visibility="hidden"/>
            <circle class="mh-chart__dot" id="mh-cross-dot" r="5" visibility="hidden"/>
            <rect class="mh-chart__hit" x="${pad.l}" y="0" width="${W - pad.l - pad.r}" height="${H}" data-pad-l="${pad.l}" data-pad-r="${pad.r}" data-w="${W}"/>
        </svg>`;
}

function mhBindChartHover(roster) {
    const chart = document.getElementById('mh-chart');
    const svg = chart?.querySelector('svg');
    const hit = svg?.querySelector('.mh-chart__hit');
    const tip = document.getElementById('mh-chart-tip');
    if (!hit || !tip) return;
    const W = Number(hit.dataset.w); const padL = Number(hit.dataset.padL); const padR = Number(hit.dataset.padR);
    const { start_min: start, end_min: end } = roster.window;
    const steps = mhHeadcountSteps(roster);
    const peak = Math.max(1, roster.members.filter((m) => m.member_type !== 'retired').length, ...steps.map((s) => s.count));
    const H = MH_CHART_H; const padT = 26; const padB = 26;
    const cross = svg.querySelector('#mh-cross');
    const dot = svg.querySelector('#mh-cross-dot');
    const move = (event) => {
        const rect = svg.getBoundingClientRect();
        const clientX = event.touches ? event.touches[0].clientX : event.clientX;
        const sx = ((clientX - rect.left) / rect.width) * W;
        const ratio = Math.min(1, Math.max(0, (sx - padL) / (W - padL - padR)));
        const t = Math.min(end - 1, Math.round((start + ratio * (end - start)) / 5) * 5);
        const info = mhHeadcountAt(roster, t);
        const px = padL + ((t - start) / (end - start)) * (W - padL - padR);
        const py = H - padB - (info.count / peak) * (H - padT - padB);
        cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
        dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible');
        tip.hidden = false;
        tip.innerHTML = `
            <div class="mh-chart__tip-head"><strong>${mhFmt(t)}</strong><span>${info.count} 人在場</span></div>
            ${info.absent.length ? `<div class="mh-chart__tip-row"><span class="mh-chart__key mh-chart__key--absent"></span>請假：${info.absent.map((a) => escapeHtml(displayName(a.username))).join('、')}</div>` : ''}
            ${info.retired.length ? `<div class="mh-chart__tip-row"><span class="mh-chart__key mh-chart__key--retired"></span>退休來：${info.retired.map(escapeHtml).join('、')}</div>` : ''}`;
        const left = (px / W) * rect.width;
        tip.style.left = `${Math.min(rect.width - tip.offsetWidth - 4, Math.max(4, left + 12))}px`;
    };
    const leave = () => {
        tip.hidden = true;
        cross.setAttribute('visibility', 'hidden');
        dot.setAttribute('visibility', 'hidden');
    };
    hit.addEventListener('mousemove', move);
    hit.addEventListener('touchstart', move, { passive: true });
    hit.addEventListener('touchmove', move, { passive: true });
    hit.addEventListener('mouseleave', leave);
}

function mhPeopleTimeline(roster) {
    const { start_min: start, end_min: end } = roster.window;
    const pct = (t) => ((t - start) / (end - start)) * 100;
    const withChanges = roster.members.filter((m) => m.member_type === 'retired' || m.ranges.length);
    const fullyHere = roster.members.filter((m) => m.member_type !== 'retired' && !m.ranges.length);
    const dividers = roster.slots.slice(1).map((slot) => `<span class="mh-people-tl__divider" style="left:${pct(slot.start_min)}%"></span>`).join('');
    const rows = withChanges.map((member) => {
        const retired = member.member_type === 'retired';
        const bars = member.ranges.map((range) => `
            <span class="mh-people-tl__bar mh-people-tl__bar--${retired ? 'retired' : 'absent'}" style="left:${pct(range.start_min)}%;width:${pct(range.end_min) - pct(range.start_min)}%"
                title="${escapeHtml(`${mhRange(range)}${range.reason ? `・${range.reason}` : ''}`)}">${escapeHtml(mhRange(range))}${range.reason ? `<small>${escapeHtml(range.reason)}</small>` : ''}</span>`).join('');
        return `
            <div class="mh-people-tl__row">
                <span class="mh-people-tl__name">${nameTag(member.username)}${retired ? '<small>退休</small>' : ''}</span>
                <div class="mh-people-tl__track ${retired ? '' : 'mh-people-tl__track--present'}">${dividers}${bars}</div>
            </div>`;
    }).join('');
    return `
        <div class="mh-people-tl">
            <div class="mh-legend">
                <span><i class="mh-chart__key mh-chart__key--present"></i>在場</span>
                <span><i class="mh-chart__key mh-chart__key--absent"></i>請假</span>
                <span><i class="mh-chart__key mh-chart__key--retired"></i>退休會來</span>
            </div>
            ${rows || '<p class="strategy-note">這天沒有人請假，也沒有退休隊員登記。</p>'}
            ${fullyHere.length ? `<p class="pp-roster__full"><b>全程在場 ${fullyHere.length}</b>　${fullyHere.map((m) => nameTag(m.username)).join('、')}</p>` : ''}
        </div>`;
}

function mhStepsTable(steps) {
    return `<table class="court-table mh-steps-table"><thead><tr><th>時間</th><th>人數</th><th>請假</th><th>退休來</th></tr></thead><tbody>${steps.map((s) => `
        <tr><td>${mhFmt(s.from)}–${mhFmt(s.to)}</td><td>${s.count}</td><td>${s.absent.map((a) => nameTag(a.username)).join('、') || '—'}</td><td>${s.retired.map(nameTag).join('、') || '—'}</td></tr>`).join('')}</tbody></table>`;
}
