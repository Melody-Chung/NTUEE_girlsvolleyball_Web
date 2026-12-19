// Personal home panel (logged-in members): next practice, court status, planned menu,
// leave / "I'm coming" form with free time ranges, captain headcount timeline and the team board.

const memberHomeState = {
    board: { posts: [], attendance: [] },
    menu: null,
    rosterDate: '',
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

function mhWindow() {
    const slots = mhSlots();
    if (!slots.length) return { start: 18 * 60, end: 22 * 60 };
    return { start: Math.min(...slots.map((s) => s.start_min)), end: Math.max(...slots.map((s) => s.end_min)) };
}

// Config stores practice weekdays Python-style (Mon=0); JS getDay() has Sun=0.
function mhPracticeJsWeekdays() {
    const days = APP_CONFIG.lottery?.practice_weekdays;
    return new Set((Array.isArray(days) ? days : []).map((d) => (Number(d) + 1) % 7));
}

// Upcoming practice dates. Today counts until practice has ended.
function mhUpcomingPracticeDates(count = 8) {
    const weekdays = mhPracticeJsWeekdays();
    if (!weekdays.size) return [];
    const now = new Date();
    const dates = [];
    const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (now.getHours() * 60 + now.getMinutes() >= mhWindow().end) cursor.setDate(cursor.getDate() + 1);
    for (let i = 0; i < 120 && dates.length < count; i += 1) {
        if (weekdays.has(cursor.getDay())) dates.push(mhIsoDate(cursor));
        cursor.setDate(cursor.getDate() + 1);
    }
    return dates;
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
    return (memberHomeState.board.attendance || []).filter((row) => row.username === me);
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
async function loadMemberHome() {
    const root = document.getElementById('member-home');
    if (!root || !currentRole() || memberHomeState.loading) return;
    memberHomeState.loading = true;
    try {
        const [board, menu] = await Promise.all([
            apiJson('/api/board').catch(() => ({ posts: [], attendance: [] })),
            apiJson('/api/practice_menu').catch(() => null),
        ]);
        memberHomeState.board = board;
        memberHomeState.menu = menu;
        const dates = mhUpcomingPracticeDates(8);
        if (!memberHomeState.rosterDate) memberHomeState.rosterDate = dates[0] || mhIsoDate(new Date());
        await renderMemberHome(dates);
        if (isCaptainRole()) loadAttendanceRoster();
    } finally {
        memberHomeState.loading = false;
    }
}

async function renderMemberHome(dates) {
    const greeting = document.getElementById('mh-greeting');
    if (greeting) {
        const type = mhMemberType();
        greeting.innerHTML = `
            <span class="mh-greeting__hi">嗨，${escapeHtml(getCurrentUsername())}</span>
            <span class="mh-type-chip mh-type-chip--${type}">${type === 'retired' ? '退休隊員' : '現役隊員'}</span>`;
    }
    await renderNextPracticeCard(dates[0] || '');
    renderAttendanceForm(dates);
    renderBoard();
}

async function renderNextPracticeCard(dateIso) {
    const box = document.getElementById('mh-next');
    if (!box) return;
    if (!dateIso) {
        box.innerHTML = `<h4 class="mh-card-title">下次練球</h4><p class="strategy-note">還沒設定練球星期，請隊長到「系統設定 → 場地與投籤」設定。</p>`;
        return;
    }
    const summary = await mhCourtSummary(dateIso);
    const retired = mhMemberType() === 'retired';
    const mine = mhMyRecords().filter((row) => row.date === dateIso);
    const slotRows = summary.map((slot) => {
        const info = mhSlots().find((item) => item.key === slot.key);
        const hits = info ? mine.filter((row) => mhOverlaps(row, info.start_min, info.end_min)) : [];
        const myChip = hits.map((row) => `<span class="mh-chip ${retired ? 'mh-chip--good' : 'mh-chip--bad'}">${retired ? '會來' : '請假'} ${escapeHtml(mhRange(row))}</span>`).join('');
        return `
            <div class="mh-slot ${slot.hasCourt ? 'mh-slot--on' : 'mh-slot--off'}">
                <span class="mh-slot__half">${escapeHtml(slotHalfLabel(slot.key) || slot.label)}</span>
                <span class="mh-slot__time">${escapeHtml(slot.label)}</span>
                <span class="mh-slot__court">${slot.unknown ? '未知' : (slot.hasCourt ? escapeHtml(slot.value) : '沒場')}</span>
                <span class="mh-slot__mine">${myChip}</span>
            </div>`;
    }).join('');
    const menu = memberHomeState.menu || {};
    const menuList = (items) => (items || []).length
        ? `<ol class="mh-menu__list">${items.map((item) => `<li>${escapeHtml(item.name || item)}</li>`).join('')}</ol>`
        : '<p class="strategy-note">尚未排定</p>';
    const hasMenu = (menu.first_half || []).length || (menu.second_half || []).length;
    const anyCourt = summary.some((slot) => slot.hasCourt);
    box.innerHTML = `
        <div class="mh-next__head">
            <h4 class="mh-card-title">下次練球</h4>
            <span class="mh-chip ${anyCourt ? 'mh-chip--good' : 'mh-chip--muted'}">${anyCourt ? '有場' : '目前沒場'}</span>
        </div>
        <div class="mh-next__date">
            <strong>${escapeHtml(mhDateLabel(dateIso))}</strong>
            <span>${escapeHtml(mhRelative(dateIso))}</span>
        </div>
        <div class="mh-slots">${slotRows}</div>
        <div class="mh-menu">
            <div class="mh-menu__head">預計菜單${menu.updated_at ? `<small>更新於 ${escapeHtml(menu.updated_at)}</small>` : ''}</div>
            ${hasMenu ? `<div class="mh-menu__cols">
                <div><span class="mh-menu__half">上半</span>${menuList(menu.first_half)}</div>
                <div><span class="mh-menu__half">下半</span>${menuList(menu.second_half)}</div>
            </div>` : '<p class="strategy-note">隊長還沒排這次的菜單。</p>'}
        </div>`;
}

// ---- leave / "I'm coming" form with free time range ------------------------------
function mhPresets(retired) {
    const win = mhWindow();
    const presets = [{ label: '整場', start: win.start, end: win.end }];
    mhSlots().forEach((slot) => presets.push({ label: slotHalfLabel(slot.key) || slot.label, start: slot.start_min, end: slot.end_min }));
    if (retired) {
        presets.push({ label: '後半小時', start: win.end - 30, end: win.end });
    } else {
        presets.push({ label: '晚到 30 分', start: win.start, end: win.start + 30 });
        presets.push({ label: '晚到 1 小時', start: win.start, end: win.start + 60 });
        presets.push({ label: '早退 30 分', start: win.end - 30, end: win.end });
    }
    return presets;
}

function renderAttendanceForm(dates) {
    const box = document.getElementById('mh-leave');
    if (!box) return;
    const retired = mhMemberType() === 'retired';
    const win = mhWindow();
    const options = dates.map((iso) => `<option value="${iso}">${escapeHtml(mhDateLabel(iso))}・${escapeHtml(mhRelative(iso))}</option>`).join('');
    const presets = mhPresets(retired).map((preset) => `
        <button type="button" class="mh-preset" data-start="${preset.start}" data-end="${preset.end}" onclick="applyMhPreset(this)">${escapeHtml(preset.label)}</button>`).join('');
    const ticks = mhSlots().map((slot) => `<span style="left:${((slot.start_min - win.start) / (win.end - win.start)) * 100}%">${escapeHtml(slotHalfLabel(slot.key) || '')}</span>`).join('');

    const records = mhMyRecords().slice().sort((a, b) => a.date.localeCompare(b.date) || a.start_min - b.start_min);
    const myList = records.length
        ? `<ul class="mh-my-records">${records.map((row) => `
            <li>
                <span class="mh-my-records__date">${escapeHtml(mhDateLabel(row.date))}</span>
                <span class="mh-my-records__slots">${escapeHtml(mhRange(row))}</span>
                <span class="mh-my-records__reason">${escapeHtml(row.reason || '')}${row.private ? ' <i class="fas fa-lock" title="只有隊長看得到原因"></i>' : ''}</span>
                <button type="button" class="link-btn" onclick="cancelAttendance(${Number(row.id)})">取消</button>
            </li>`).join('')}</ul>`
        : `<p class="strategy-note">${retired ? '還沒有登記要來的日期。' : '目前沒有請假。'}</p>`;

    box.innerHTML = `
        <h4 class="mh-card-title">${retired ? '我會來練球' : '請假'}</h4>
        <p class="strategy-note">${retired ? '退休隊員預設不會來，選好日期和時間讓隊長知道你會來。' : '現役隊員預設全程都會到；晚到、早退或整場不能來都在這裡登記。'}</p>
        <form class="mh-form" onsubmit="submitAttendance(event)">
            <label class="mh-field">
                <span>日期</span>
                <select id="mh-date" onchange="toggleMhCustomDate(this.value)">
                    ${options}
                    <option value="custom">其他日期…</option>
                </select>
                <input type="date" id="mh-date-custom" min="${mhIsoDate(new Date())}" hidden>
            </label>
            <div class="mh-field">
                <span>${retired ? '會來的時間' : '不在的時間'}</span>
                <div class="mh-presets">${presets}</div>
                <div class="mh-time-row">
                    <select id="mh-start" onchange="updateMhRangePreview()" aria-label="開始時間">${mhTimeOptions(win.start, win.end - MH_TIME_STEP, win.start)}</select>
                    <span>到</span>
                    <select id="mh-end" onchange="updateMhRangePreview()" aria-label="結束時間">${mhTimeOptions(win.start + MH_TIME_STEP, win.end, win.end)}</select>
                </div>
                <div class="mh-range-preview" aria-hidden="true">
                    <div class="mh-range-preview__track"><div class="mh-range-preview__fill mh-range-preview__fill--${retired ? 'attend' : 'absent'}" id="mh-range-fill"></div></div>
                    <div class="mh-range-preview__ticks">${ticks}<span style="left:100%"></span></div>
                    <div class="mh-range-preview__labels"><span>${mhFmt(win.start)}</span><span id="mh-range-text"></span><span>${mhFmt(win.end)}</span></div>
                </div>
            </div>
            <label class="mh-field">
                <span>${retired ? '備註（選填）' : '原因'}</span>
                <textarea id="mh-reason" rows="2" maxlength="200" placeholder="${retired ? '例如：會帶飲料' : '例如：期中考、實驗課晚下課'}" ${retired ? '' : 'required'}></textarea>
            </label>
            ${retired ? '' : `<label class="mh-check"><input type="checkbox" id="mh-private"> 原因只讓隊長看到</label>`}
            <button type="submit" class="court-btn court-btn--primary">${retired ? '登記會來' : '送出請假'}</button>
        </form>
        <div class="mh-my-records__head">我的登記</div>
        ${myList}`;
    updateMhRangePreview();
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

function toggleMhCustomDate(value) {
    const input = document.getElementById('mh-date-custom');
    if (input) input.hidden = value !== 'custom';
}

async function submitAttendance(event) {
    event.preventDefault();
    const select = document.getElementById('mh-date');
    const date = select.value === 'custom' ? document.getElementById('mh-date-custom').value : select.value;
    const start = document.getElementById('mh-start').value;
    const end = document.getElementById('mh-end').value;
    const reason = document.getElementById('mh-reason').value.trim();
    const isPrivate = document.getElementById('mh-private')?.checked || false;
    if (!date) return showToast('請選擇日期。', 'error');
    if (!(mhToMin(end) > mhToMin(start))) return showToast('結束時間要晚於開始時間。', 'error');
    try {
        await apiJson('/api/attendance', { method: 'POST', body: { date, start, end, reason, private: isPrivate } });
        showToast(mhMemberType() === 'retired' ? '已登記，隊長會看到你要來！' : '已送出請假。', 'success');
        await loadMemberHome();
    } catch (error) {
        showToast(error.message || '登記失敗。', 'error');
    }
}

async function cancelAttendance(recordId) {
    if (!confirm('取消這筆登記？')) return;
    try {
        await apiJson(`/api/attendance/${recordId}`, { method: 'DELETE' });
        await loadMemberHome();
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
    if (dateIso) memberHomeState.rosterDate = dateIso;
    const day = memberHomeState.rosterDate || mhIsoDate(new Date());
    try {
        const roster = await apiJson(`/api/attendance/roster?date=${encodeURIComponent(day)}`);
        memberHomeState.roster = roster;
        renderAttendanceRoster(roster);
    } catch (error) {
        box.innerHTML = `<p class="strategy-note">名單載入失敗：${escapeHtml(error.message || '')}</p>`;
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
        return `<div class="mh-stat"><span class="mh-stat__label">${escapeHtml(slotHalfLabel(slot.key) || slot.label)}最少</span><strong>${low}</strong><span>人</span></div>`;
    }).join('');

    box.innerHTML = `
        <div class="mh-roster__head">
            <h4 class="mh-card-title">出席人數</h4>
            <input type="date" value="${escapeHtml(roster.date)}" onchange="loadAttendanceRoster(this.value)" aria-label="日期">
        </div>
        <div class="mh-stats">
            ${slotSummary}
            ${minStep ? `<div class="mh-stat"><span class="mh-stat__label">最少的時候</span><strong>${minStep.count}</strong><span>人・${mhFmt(minStep.from)}–${mhFmt(minStep.to)}</span></div>` : ''}
            ${maxStep ? `<div class="mh-stat"><span class="mh-stat__label">最多</span><strong>${maxStep.count}</strong><span>人</span></div>` : ''}
        </div>
        <div class="mh-chart" id="mh-chart">${mhHeadcountSvg(roster, steps, peak)}<div class="mh-chart__tip" id="mh-chart-tip" hidden></div></div>
        ${mhPeopleTimeline(roster)}
        <details class="mh-table-view"><summary>表格檢視</summary>${mhStepsTable(steps)}</details>
        <p class="strategy-note">現役隊員沒請假的時間都算在場；退休隊員只算自己登記會來的時間。隊員身分（現役／退休）可在「帳號審核」的成員名單調整。</p>`;
    mhBindChartHover(roster);
}

function mhHeadcountSvg(roster, steps, peak) {
    const W = 720; const H = 220;
    const pad = { l: 34, r: 12, t: 26, b: 26 };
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
    const H = 220; const padT = 26; const padB = 26;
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
            ${info.absent.length ? `<div class="mh-chart__tip-row"><span class="mh-chart__key mh-chart__key--absent"></span>請假：${info.absent.map((a) => escapeHtml(a.username)).join('、')}</div>` : ''}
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
                <span class="mh-people-tl__name">${escapeHtml(member.username)}${retired ? '<small>退休</small>' : ''}</span>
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
            ${fullyHere.length ? `<div class="mh-people-tl__full"><span class="mh-people-tl__name">全程在場 ${fullyHere.length}</span><div class="mh-people">${fullyHere.map((m) => `<span class="mh-person">${escapeHtml(m.username)}</span>`).join('')}</div></div>` : ''}
        </div>`;
}

function mhStepsTable(steps) {
    return `<table class="court-table mh-steps-table"><thead><tr><th>時間</th><th>人數</th><th>請假</th><th>退休來</th></tr></thead><tbody>${steps.map((s) => `
        <tr><td>${mhFmt(s.from)}–${mhFmt(s.to)}</td><td>${s.count}</td><td>${s.absent.map((a) => escapeHtml(a.username)).join('、') || '—'}</td><td>${s.retired.map(escapeHtml).join('、') || '—'}</td></tr>`).join('')}</tbody></table>`;
}

// ---- board ----------------------------------------------------------------------
function mhTime(value) {
    const text = String(value || '').replace(' ', 'T');
    const dateObj = new Date(text);
    if (Number.isNaN(dateObj.getTime())) return escapeHtml(value || '');
    const pad = (n) => String(n).padStart(2, '0');
    return `${dateObj.getMonth() + 1}/${dateObj.getDate()} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}`;
}

function mhBody(text) {
    return escapeHtml(text).replace(/\n/g, '<br>');
}

function mhAvatar(name) {
    return `<span class="member-avatar">${escapeHtml(String(name || '?').charAt(0).toUpperCase())}</span>`;
}

function renderBoard() {
    const box = document.getElementById('mh-board');
    if (!box) return;
    const me = getCurrentUsername();
    const captain = isCaptainRole();
    const leaveItems = (memberHomeState.board.attendance || []).slice()
        .sort((a, b) => a.date.localeCompare(b.date) || a.start_min - b.start_min);
    const leaveHtml = leaveItems.length
        ? `<ul class="mh-leave-feed">${leaveItems.map((item) => `
            <li class="mh-leave-feed__item mh-leave-feed__item--${item.status}">
                <span class="mh-leave-feed__date">${escapeHtml(mhDateLabel(item.date))}</span>
                <strong>${escapeHtml(item.username)}</strong>
                <span class="mh-chip ${item.status === 'attend' ? 'mh-chip--good' : 'mh-chip--bad'}">${item.status === 'attend' ? '會來' : '請假'} ${escapeHtml(mhRange(item))}</span>
                <span class="mh-leave-feed__reason">${item.reason ? escapeHtml(item.reason) : (item.private ? '<i class="fas fa-lock"></i> 原因只給隊長' : '')}</span>
            </li>`).join('')}</ul>`
        : '<p class="strategy-note">近期沒有人請假。</p>';

    const posts = memberHomeState.board.posts || [];
    const postHtml = posts.length ? posts.map((post) => `
        <article class="mh-post">
            <header class="mh-post__head">
                ${mhAvatar(post.username)}
                <div><strong>${escapeHtml(post.username)}</strong><small>${mhTime(post.created_at)}</small></div>
                ${post.username === me || captain ? `<button type="button" class="icon-btn" title="刪除" onclick="deleteBoardPost(${Number(post.id)})"><i class="fas fa-trash-alt"></i></button>` : ''}
            </header>
            <div class="mh-post__body">${mhBody(post.body)}</div>
            <div class="mh-replies">
                ${(post.replies || []).map((reply) => `
                    <div class="mh-reply">
                        ${mhAvatar(reply.username)}
                        <div class="mh-reply__bubble"><strong>${escapeHtml(reply.username)}</strong> ${mhBody(reply.body)}<small>${mhTime(reply.created_at)}</small></div>
                        ${reply.username === me || captain ? `<button type="button" class="icon-btn" title="刪除" onclick="deleteBoardPost(${Number(reply.id)})"><i class="fas fa-times"></i></button>` : ''}
                    </div>`).join('')}
                <form class="mh-reply-form" onsubmit="submitBoardPost(event, ${Number(post.id)})">
                    <input type="text" maxlength="2000" placeholder="回覆…" aria-label="回覆">
                    <button type="submit" class="court-btn court-btn--ghost">送出</button>
                </form>
            </div>
        </article>`).join('') : '<p class="strategy-note">還沒有留言，來發第一篇吧！</p>';

    box.innerHTML = `
        <h4 class="mh-card-title">隊伍留言板</h4>
        <div class="mh-board__section-label">近期請假／出席</div>
        ${leaveHtml}
        <form class="mh-composer" onsubmit="submitBoardPost(event)">
            ${mhAvatar(me)}
            <textarea rows="2" maxlength="2000" placeholder="想跟大家說什麼？（例如：週五誰可以帶球車）" aria-label="新留言"></textarea>
            <button type="submit" class="court-btn court-btn--primary">發布</button>
        </form>
        <div class="mh-posts">${postHtml}</div>`;
}

async function submitBoardPost(event, parentId = null) {
    event.preventDefault();
    const field = event.target.querySelector('textarea, input[type="text"]');
    const body = field.value.trim();
    if (!body) return;
    try {
        await apiJson('/api/board', { method: 'POST', body: { body, parent_id: parentId } });
        field.value = '';
        memberHomeState.board = await apiJson('/api/board');
        renderBoard();
    } catch (error) {
        showToast(error.message || '發布失敗。', 'error');
    }
}

async function deleteBoardPost(postId) {
    if (!confirm('刪除這則留言？')) return;
    try {
        await apiJson(`/api/board/${postId}`, { method: 'DELETE' });
        memberHomeState.board = await apiJson('/api/board');
        renderBoard();
    } catch (error) {
        showToast(error.message || '刪除失敗。', 'error');
    }
}
