// Personal home panel (logged-in members): next practice, court status, planned menu,
// leave / "I'm coming" form, captain attendance roster and the team board.

const memberHomeState = {
    board: { posts: [], attendance: [] },
    menu: null,
    rosterDate: '',
    loading: false,
};

const MH_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function mhIsoDate(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function mhParse(iso) {
    return new Date(`${iso}T00:00:00`);
}

function mhDateLabel(iso, withYear = false) {
    const dateObj = mhParse(iso);
    const base = `${dateObj.getMonth() + 1}/${dateObj.getDate()} (${MH_WEEKDAYS[dateObj.getDay()]})`;
    return withYear ? `${dateObj.getFullYear()}/${base}` : base;
}

function mhMemberType() {
    return AppSession.user?.member_type === 'retired' ? 'retired' : 'active';
}

// Config stores practice weekdays Python-style (Mon=0); JS getDay() has Sun=0.
function mhPracticeJsWeekdays() {
    const days = APP_CONFIG.lottery?.practice_weekdays;
    return new Set((Array.isArray(days) ? days : []).map((d) => (Number(d) + 1) % 7));
}

// Upcoming practice dates. Today counts until its last slot has ended.
function mhUpcomingPracticeDates(count = 8) {
    const weekdays = mhPracticeJsWeekdays();
    if (!weekdays.size) return [];
    const now = new Date();
    const lastEnd = Math.max(...configSlots().map((slot) => Number(slot.end_hour) || 0));
    const dates = [];
    const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (now.getHours() >= lastEnd) cursor.setDate(cursor.getDate() + 1);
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

function mhMyStatus(dateIso, slotKey) {
    return mhMyRecords().find((row) => row.date === dateIso && row.slot_key === slotKey) || null;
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
        if (!memberHomeState.rosterDate) {
            const todayIso = mhIsoDate(new Date());
            memberHomeState.rosterDate = dates[0] === todayIso || !dates.length ? todayIso : dates[0];
        }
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
    const slotRows = summary.map((slot) => {
        const mine = mhMyStatus(dateIso, slot.key);
        const myChip = retired
            ? (mine ? '<span class="mh-chip mh-chip--good">我會來</span>' : '')
            : (mine ? '<span class="mh-chip mh-chip--bad">已請假</span>' : '');
        return `
            <div class="mh-slot ${slot.hasCourt ? 'mh-slot--on' : 'mh-slot--off'}">
                <span class="mh-slot__half">${escapeHtml(slotHalfLabel(slot.key) || slot.label)}</span>
                <span class="mh-slot__time">${escapeHtml(slot.label)}</span>
                <span class="mh-slot__court">${slot.unknown ? '未知' : (slot.hasCourt ? escapeHtml(slot.value) : '沒場')}</span>
                ${myChip}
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

function renderAttendanceForm(dates) {
    const box = document.getElementById('mh-leave');
    if (!box) return;
    const retired = mhMemberType() === 'retired';
    const options = dates.map((iso) => `<option value="${iso}">${escapeHtml(mhDateLabel(iso))}・${escapeHtml(mhRelative(iso))}</option>`).join('');
    const slotChips = configSlots().map((slot) => `
        <label class="court-weekday-option mh-slot-option">
            <input type="checkbox" name="mh-slot" value="${escapeHtml(slot.key)}" checked>
            <span class="mh-slot-option__half">${escapeHtml(slotHalfLabel(slot.key) || slot.label)}</span>
            <small>${escapeHtml(slot.label)}</small>
        </label>`).join('');
    const records = mhMyRecords().slice().sort((a, b) => a.date.localeCompare(b.date) || a.slot_key.localeCompare(b.slot_key));
    const grouped = new Map();
    records.forEach((row) => {
        if (!grouped.has(row.date)) grouped.set(row.date, []);
        grouped.get(row.date).push(row);
    });
    const myList = grouped.size
        ? `<ul class="mh-my-records">${[...grouped.entries()].map(([iso, rows]) => `
            <li>
                <span class="mh-my-records__date">${escapeHtml(mhDateLabel(iso))}</span>
                <span class="mh-my-records__slots">${rows.map((row) => escapeHtml(slotHalfLabel(row.slot_key))).join('、')}</span>
                <span class="mh-my-records__reason">${escapeHtml(rows[0].reason || '')}${rows[0].private ? ' <i class="fas fa-lock" title="只有隊長看得到原因"></i>' : ''}</span>
                <button type="button" class="link-btn" onclick="cancelAttendance('${iso}')">取消</button>
            </li>`).join('')}</ul>`
        : `<p class="strategy-note">${retired ? '還沒有登記要來的日期。' : '目前沒有請假。'}</p>`;
    box.innerHTML = `
        <h4 class="mh-card-title">${retired ? '我會來練球' : '請假'}</h4>
        <p class="strategy-note">${retired ? '退休隊員預設不會來，選好日期和時段讓隊長知道你會來。' : '現役隊員預設每次都會到，不能來請在這裡登記。'}</p>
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
                <span>時段</span>
                <div class="court-weekday-filter mh-slot-options">${slotChips}</div>
            </div>
            <label class="mh-field">
                <span>${retired ? '備註（選填）' : '原因'}</span>
                <textarea id="mh-reason" rows="2" maxlength="200" placeholder="${retired ? '例如：會晚 30 分鐘到' : '例如：期中考、身體不舒服'}" ${retired ? '' : 'required'}></textarea>
            </label>
            ${retired ? '' : `<label class="mh-check"><input type="checkbox" id="mh-private"> 原因只讓隊長看到</label>`}
            <button type="submit" class="court-btn court-btn--primary">${retired ? '登記會來' : '送出請假'}</button>
        </form>
        <div class="mh-my-records__head">我的登記</div>
        ${myList}`;
}

function toggleMhCustomDate(value) {
    const input = document.getElementById('mh-date-custom');
    if (input) input.hidden = value !== 'custom';
}

async function submitAttendance(event) {
    event.preventDefault();
    const select = document.getElementById('mh-date');
    const date = select.value === 'custom' ? document.getElementById('mh-date-custom').value : select.value;
    const slots = [...document.querySelectorAll('input[name="mh-slot"]:checked')].map((input) => input.value);
    const reason = document.getElementById('mh-reason').value.trim();
    const isPrivate = document.getElementById('mh-private')?.checked || false;
    if (!date) return showToast('請選擇日期。', 'error');
    if (!slots.length) return showToast('請至少選一個時段。', 'error');
    try {
        await apiJson('/api/attendance', { method: 'POST', body: { date, slots, reason, private: isPrivate } });
        showToast(mhMemberType() === 'retired' ? '已登記，隊長會看到你要來！' : '已送出請假。', 'success');
        await loadMemberHome();
    } catch (error) {
        showToast(error.message || '登記失敗。', 'error');
    }
}

async function cancelAttendance(date) {
    if (!confirm(`取消 ${mhDateLabel(date)} 的登記？`)) return;
    try {
        await apiJson('/api/attendance', { method: 'DELETE', body: { date } });
        await loadMemberHome();
    } catch (error) {
        showToast(error.message || '取消失敗。', 'error');
    }
}

// ---- captain roster --------------------------------------------------------
async function loadAttendanceRoster(dateIso) {
    const box = document.getElementById('mh-roster');
    if (!box || !isCaptainRole()) return;
    if (dateIso) memberHomeState.rosterDate = dateIso;
    const day = memberHomeState.rosterDate || mhIsoDate(new Date());
    try {
        const data = await apiJson(`/api/attendance/roster?date=${encodeURIComponent(day)}`);
        const names = (list, extra) => list.length
            ? list.map((item) => `<span class="mh-person" title="${escapeHtml(item[extra] || '')}">${escapeHtml(item.username)}${item[extra] ? `<small>${escapeHtml(item[extra])}</small>` : ''}</span>`).join('')
            : '<span class="strategy-note">—</span>';
        box.innerHTML = `
            <div class="mh-roster__head">
                <h4 class="mh-card-title">出席名單</h4>
                <input type="date" value="${escapeHtml(day)}" onchange="loadAttendanceRoster(this.value)" aria-label="日期">
            </div>
            <div class="mh-roster__grid">
                ${data.slots.map((slot) => `
                    <div class="mh-roster__slot">
                        <div class="mh-roster__slot-head">
                            <span class="mh-slot__half">${escapeHtml(slotHalfLabel(slot.key) || slot.label)}</span>
                            <span class="strategy-note">${escapeHtml(slot.label)}</span>
                            <strong class="mh-roster__total">${slot.coming.length + slot.retired.length} 人</strong>
                        </div>
                        <div class="mh-roster__group"><span class="mh-roster__label mh-roster__label--good">會來 ${slot.coming.length}</span><div class="mh-people">${names(slot.coming)}</div></div>
                        <div class="mh-roster__group"><span class="mh-roster__label mh-roster__label--bad">請假 ${slot.absent.length}</span><div class="mh-people">${names(slot.absent, 'reason')}</div></div>
                        <div class="mh-roster__group"><span class="mh-roster__label">退休會來 ${slot.retired.length}</span><div class="mh-people">${names(slot.retired, 'note')}</div></div>
                    </div>`).join('')}
            </div>
            <p class="strategy-note">現役隊員沒請假就算會來；退休隊員要自己登記才會出現在名單。隊員身分（現役／退休）可在「帳號審核」的成員名單調整。</p>`;
    } catch (error) {
        box.innerHTML = `<p class="strategy-note">名單載入失敗：${escapeHtml(error.message || '')}</p>`;
    }
}

// ---- board ------------------------------------------------------------------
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
    const attendance = memberHomeState.board.attendance || [];
    const grouped = new Map();
    attendance.forEach((row) => {
        const key = `${row.date}|${row.username}|${row.status}`;
        if (!grouped.has(key)) grouped.set(key, { ...row, slots: [] });
        grouped.get(key).slots.push(row.slot_key);
    });
    const leaveItems = [...grouped.values()].sort((a, b) => a.date.localeCompare(b.date));
    const leaveHtml = leaveItems.length
        ? `<ul class="mh-leave-feed">${leaveItems.map((item) => `
            <li class="mh-leave-feed__item mh-leave-feed__item--${item.status}">
                <span class="mh-leave-feed__date">${escapeHtml(mhDateLabel(item.date))}</span>
                <strong>${escapeHtml(item.username)}</strong>
                <span class="mh-chip ${item.status === 'attend' ? 'mh-chip--good' : 'mh-chip--bad'}">${item.status === 'attend' ? '會來' : '請假'}・${item.slots.map((key) => escapeHtml(slotHalfLabel(key))).join('、')}</span>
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
