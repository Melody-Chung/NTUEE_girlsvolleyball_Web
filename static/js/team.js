// ==========================================
// 隊員: the roster (click the team name), everyone's own profile, 頭貼 and a Discord-like
// online status (上線 / 閒置 / 離線) on avatars across the site.
// ==========================================

const TEAM_POSITIONS = [
    { key: 'S', label: '舉球' }, { key: 'OH', label: '大砲' }, { key: 'MB', label: '攔中' },
    { key: 'OP', label: '對角' }, { key: 'BK', label: '背' }, { key: 'L', label: '自由' },
];
const TEAM_TITLES = ['隊長', '副隊長', '總務', '器材', '公關', '教學', '美宣'];
const PRESENCE_LABELS = { online: '上線中', idle: '閒置', offline: '離線' };
const PRESENCE_BEAT_MS = 60 * 1000;
const PRESENCE_IDLE_MS = 5 * 60 * 1000;

const teamState = {
    members: [], byName: {}, statuses: {}, me: '', loaded: false,
    filter: sessionStorage.getItem('vbt_team_filter') || 'active',
    timer: null, lastInput: Date.now(), wasIdle: false, avatarBusy: false,
};

if (window.APP_BOOTSTRAP?.profile) { // 暱稱 and 頭貼 of the person signed in: no need to wait for the roster
    teamState.byName[window.APP_BOOTSTRAP.profile.username] = window.APP_BOOTSTRAP.profile;
}

function teamPositionColor(key) {
    const role = typeof LU_ROLES !== 'undefined' ? LU_ROLES.find((r) => r.key === key) : null;
    return role ? { bg: role.color, ink: role.ink } : { bg: '#8a8f98', ink: '#fff' };
}

function teamDisplayName(name) {
    return teamState.byName[name]?.nickname || name;
}

function presenceOf(name) {
    return teamState.statuses[name] || 'offline';
}

// --- data -------------------------------------------------------------------

async function loadTeamDirectory() {
    if (!currentRole()) return;
    const data = await apiJson('/api/team');
    teamState.members = data.members || [];
    teamState.byName = Object.fromEntries(teamState.members.map((m) => [m.username, m]));
    teamState.statuses = data.statuses || {};
    teamState.me = data.me || getCurrentUsername();
    teamState.loaded = true;
    paintAvatars();
    paintNames();
    paintTopbarAvatar();
}

// Names drawn before the roster arrived (or before a 暱稱 changed) show the 暱稱 now.
function paintNames(root = document) {
    root.querySelectorAll('[data-name]').forEach((el) => {
        if (el.dataset.name) el.textContent = teamDisplayName(el.dataset.name);
    });
}

function startPresence() {
    if (!currentRole() || teamState.timer) return;
    loadTeamDirectory().catch((error) => console.warn('team directory', error));
    sendPresence();
    teamState.timer = setInterval(sendPresence, PRESENCE_BEAT_MS);
    const touch = () => {
        teamState.lastInput = Date.now();
        if (teamState.wasIdle) sendPresence(); // back from 閒置: show 上線 right away
    };
    ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'].forEach((type) => {
        document.addEventListener(type, touch, { passive: true, capture: true });
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) touch(); });
}

async function sendPresence() {
    if (!currentRole()) return;
    const idleMs = Date.now() - teamState.lastInput;
    teamState.wasIdle = idleMs >= PRESENCE_IDLE_MS;
    try {
        const data = await apiJson('/api/presence', { method: 'POST', body: { idle_seconds: Math.round(idleMs / 1000) } });
        teamState.statuses = data.statuses || {};
        paintPresence();
    } catch (error) {
        console.warn('presence', error);
    }
}

// --- avatars everywhere -------------------------------------------------------

function presenceDot(name) {
    if (!teamState.byName[name]) return '';
    const status = presenceOf(name);
    return `<i class="presence-dot" data-user="${escapeHtml(name)}" data-status="${status}" title="${PRESENCE_LABELS[status]}"></i>`;
}

// Without a photo everyone still gets their own steady colour.
const AVATAR_COLORS = ['#c2543b', '#a8651c', '#5c7a35', '#2b7f6d', '#2f7199', '#5860a6', '#875293', '#a84b6a'];
function avatarColor(name) {
    const sum = [...String(name || '')].reduce((total, char) => (total * 31 + char.codePointAt(0)) % 9973, 7);
    return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

// The round avatar: 頭貼 if they set one, else their initial; the status dot on its corner.
function teamAvatar(name, size = 'sm') {
    const member = teamState.byName[name];
    const label = member?.nickname || name || '?';
    const inner = member?.avatar_url
        ? `<img src="${escapeHtml(member.avatar_url)}" alt="" loading="lazy" decoding="async">`
        : escapeHtml(String(label).charAt(0).toUpperCase());
    return `<span class="member-avatar fb-avatar${size ? ` fb-avatar--${size}` : ''}${member?.avatar_url ? ' has-photo' : ''}" style="--av:${avatarColor(name)}" data-user="${escapeHtml(name || '')}" data-size="${size}">${inner}${presenceDot(name)}</span>`;
}

// Avatars drawn before the roster arrived get their 頭貼 and dot now.
function paintAvatars(root = document) {
    root.querySelectorAll('.member-avatar[data-user]').forEach((el) => {
        if (!el.dataset.user || el.closest('.tm-keep')) return;
        el.outerHTML = teamAvatar(el.dataset.user, el.dataset.size ?? 'sm');
    });
}

function paintPresence() {
    document.querySelectorAll('.presence-dot[data-user]').forEach((dot) => {
        const status = presenceOf(dot.dataset.user);
        dot.dataset.status = status;
        dot.title = PRESENCE_LABELS[status];
    });
    document.querySelectorAll('[data-presence-text]').forEach((el) => {
        el.textContent = PRESENCE_LABELS[presenceOf(el.dataset.presenceText)];
        el.dataset.status = presenceOf(el.dataset.presenceText);
    });
    const count = document.getElementById('tm-online-count');
    if (count) count.textContent = teamOnlineText();
    paintTopbarAvatar();
    if (typeof vbPaintFriends === 'function') vbPaintFriends(); // the game lobby's invite list
}

function paintTopbarAvatar() {
    const box = document.getElementById('display-avatar');
    const me = teamState.byName[getCurrentUsername()];
    if (!box || !me) return;
    box.innerHTML = me.avatar_url ? `<img src="${escapeHtml(me.avatar_url)}" alt="">` : escapeHtml((me.nickname || me.username).charAt(0).toUpperCase());
    box.closest('.avatar')?.classList.toggle('has-photo', !!me.avatar_url);
    box.closest('.avatar')?.style.setProperty('--av', avatarColor(me.username));
    const btn = box.closest('.avatar');
    if (btn && !btn.querySelector('.presence-dot')) btn.insertAdjacentHTML('beforeend', presenceDot(me.username));
}

// --- 隊員 page -----------------------------------------------------------------

function openTeamPage() {
    showSection(currentRole() ? 'team' : 'home');
}

async function loadTeamPage() {
    const box = document.getElementById('team-root');
    if (!box) return;
    if (!teamState.loaded) box.innerHTML = '<div class="skeleton skeleton--card"></div><div class="skeleton skeleton--card"></div>';
    try {
        await loadTeamDirectory();
        renderTeamPage();
    } catch (error) {
        box.innerHTML = loadFailedHtml(error.message, 'loadTeamPage()');
    }
}

function teamOnlineText() {
    const online = teamState.members.filter((m) => presenceOf(m.username) !== 'offline').length;
    return online ? `${online} 人在線上` : '目前沒有人在線上';
}

function setTeamFilter(filter) {
    teamState.filter = filter;
    sessionStorage.setItem('vbt_team_filter', filter);
    renderTeamPage();
}

function teamSorted(list) {
    const titled = (m) => (m.title ? 0 : 1);
    return [...list].sort((a, b) => titled(a) - titled(b)
        || (TEAM_TITLES.indexOf(a.title) + 99) % 100 - (TEAM_TITLES.indexOf(b.title) + 99) % 100
        || teamDisplayName(a.username).localeCompare(teamDisplayName(b.username), 'zh-Hant'));
}

function positionChips(positions) {
    return (positions || []).map((key) => {
        const pos = TEAM_POSITIONS.find((p) => p.key === key);
        const { bg, ink } = teamPositionColor(key);
        return pos ? `<span class="tm-pos" style="--pos-bg:${bg}; --pos-ink:${ink}">${pos.label}</span>` : '';
    }).join('');
}

function memberBadges(m) {
    return `${m.title ? `<span class="tm-badge tm-badge--title">${escapeHtml(m.title)}</span>` : ''}${m.member_type === 'retired' ? '<span class="tm-badge tm-badge--retired">退休</span>' : ''}`;
}

function renderTeamPage() {
    const box = document.getElementById('team-root');
    if (!box) return;
    const active = teamState.members.filter((m) => m.member_type !== 'retired');
    const retired = teamState.members.filter((m) => m.member_type === 'retired');
    const shown = teamSorted((retired.length && { retired, all: teamState.members }[teamState.filter]) || active);
    const seg = [['active', `現役 ${active.length}`], ['retired', `退休 ${retired.length}`], ['all', '全部']].filter(() => retired.length).map(([key, label]) => `
        <button type="button" role="radio" class="pc-seg__btn${teamState.filter === key ? ' is-active' : ''}" aria-checked="${teamState.filter === key}" onclick="setTeamFilter('${key}')">${label}</button>`).join('');
    box.innerHTML = `
        <div class="tm-toolbar">
            ${seg ? `<div class="pc-seg" role="radiogroup" aria-label="篩選隊員">${seg}</div>` : ''}
            <span class="tm-online"><i class="presence-dot presence-dot--inline" data-status="online"></i><span id="tm-online-count">${teamOnlineText()}</span></span>
            <button type="button" class="court-btn" onclick="showSection('profile')"><i class="fas fa-user-edit"></i> 編輯我的資料</button>
        </div>
        ${shown.length ? `<div class="tm-grid">${shown.map(renderMemberCard).join('')}</div>` : '<p class="panel-placeholder">這裡還沒有人。</p>'}`;
}

function renderMemberCard(m) {
    const me = m.username === teamState.me;
    return `
        <button type="button" class="tm-card${me ? ' is-me' : ''}" onclick="openMemberDialog('${escapeHtml(m.username)}')">
            ${teamAvatar(m.username, 'lg')}
            <span class="tm-card__name">${escapeHtml(m.nickname || m.username)}${me ? '<small>（你）</small>' : ''}</span>
            <span class="tm-card__sub">${m.nickname ? `@${escapeHtml(m.username)}` : ''}${m.nickname && m.dept_year ? '・' : ''}${escapeHtml(m.dept_year)}</span>
            <span class="tm-card__badges">${memberBadges(m)}</span>
            <span class="tm-card__pos">${positionChips(m.positions)}</span>
            ${m.motto ? `<span class="tm-card__motto">「${escapeHtml(m.motto)}」</span>` : ''}
        </button>`;
}

function openMemberDialog(username) {
    const m = teamState.byName[username];
    const dialog = document.getElementById('member-dialog');
    if (!m || !dialog) return;
    const me = username === teamState.me;
    const status = presenceOf(username);
    dialog.innerHTML = `
        <div class="tm-dialog">
            <button type="button" class="tm-dialog__close" onclick="document.getElementById('member-dialog').close()" aria-label="關閉"><i class="fas fa-times"></i></button>
            <div class="tm-dialog__head">
                ${teamAvatar(username, 'xl')}
                <div>
                    <h3>${escapeHtml(m.nickname || m.username)}</h3>
                    <p class="tm-dialog__sub">@${escapeHtml(m.username)}${m.dept_year ? `・${escapeHtml(m.dept_year)}` : ''}</p>
                    <p class="tm-dialog__status" data-presence-text="${escapeHtml(username)}" data-status="${status}">${PRESENCE_LABELS[status]}</p>
                </div>
            </div>
            <div class="tm-card__badges">${memberBadges(m)}${m.member_type !== 'retired' ? '<span class="tm-badge">現役</span>' : ''}</div>
            ${m.positions.length ? `<div class="tm-dialog__row"><span>打的位置</span><div class="tm-card__pos">${positionChips(m.positions)}</div></div>` : ''}
            ${m.motto ? `<blockquote class="tm-dialog__motto">${escapeHtml(m.motto)}</blockquote>` : ''}
            <div class="tm-dialog__intro">${m.intro ? escapeHtml(m.intro) : `<span class="muted">${me ? '還沒寫自我介紹。' : '這個人還沒寫自我介紹。'}</span>`}</div>
            ${me ? '<button type="button" class="court-btn court-btn--primary" onclick="document.getElementById(\'member-dialog\').close(); showSection(\'profile\')"><i class="fas fa-user-edit"></i> 編輯我的資料</button>' : ''}
        </div>`;
    dialog.showModal();
}

// --- 個人資料 ---------------------------------------------------------------------

async function loadProfilePage() {
    const box = document.getElementById('profile-root');
    if (!box) return;
    const form = box.querySelector('form');
    if (form?.dataset.edited && form.dataset.user === getCurrentUsername()) return; // came back to unsaved words
    box.innerHTML = '<div class="skeleton skeleton--card"></div>';
    try {
        const me = await apiJson('/api/profile');
        renderProfilePage(me);
    } catch (error) {
        box.innerHTML = loadFailedHtml(error.message, 'loadProfilePage()');
    }
}

function profilePhotoHtml(me) {
    const avatar = me.avatar_url
        ? `<img src="${escapeHtml(me.avatar_url)}" alt="我的頭貼">`
        : `<span>${escapeHtml((me.nickname || me.username).charAt(0).toUpperCase())}</span>`;
    return `
        <div class="pf-photo__img${me.avatar_url ? ' has-photo' : ''}" style="--av:${avatarColor(me.username)}">${avatar}</div>
        <label class="court-btn pf-photo__btn"><i class="fas fa-camera"></i> ${me.avatar_url ? '換頭貼' : '上傳頭貼'}
            <input type="file" accept="image/*" onchange="uploadAvatar(this)" hidden></label>
        ${me.avatar_url ? '<button type="button" class="court-btn court-btn--ghost" onclick="removeAvatar()">移除頭貼</button>' : ''}
        <p class="pf-hint">會自動裁成正方形。只有登入的隊員看得到。</p>
        <p class="pf-handle">@${escapeHtml(me.username)}</p>
`;
}

// Only the photo changes; whatever is being typed in the form stays.
function paintProfilePhoto(me) {
    const section = document.querySelector('#profile-root .pf-photo');
    if (section) section.innerHTML = profilePhotoHtml(me);
}

function markProfileEdited(event) {
    if (event.target.type === 'file') return;
    event.currentTarget.dataset.edited = 'true';
    event.currentTarget.querySelector('.pf-unsaved').hidden = false;
}

function renderProfilePage(me) {
    const box = document.getElementById('profile-root');
    if (!box) return;
    teamState.byName[me.username] = { ...(teamState.byName[me.username] || {}), ...me };
    const counter = (id, max, value) => `<small class="pf-count" id="${id}-count">${value.length} / ${max}</small>`;
    box.innerHTML = `
        <form class="pf-layout" data-user="${escapeHtml(me.username)}" onsubmit="saveProfile(event)" oninput="markProfileEdited(event)" novalidate>
            <section class="card pf-photo">${profilePhotoHtml(me)}</section>
            <section class="card pf-form">
                <div class="pf-grid">
                    <label class="pf-field"><span>暱稱</span><input name="nickname" maxlength="20" value="${escapeHtml(me.nickname)}" placeholder="大家怎麼叫你"></label>
                    <label class="pf-field"><span>系級</span><input name="dept_year" maxlength="20" value="${escapeHtml(me.dept_year)}" placeholder="例如 電機三、電資碩一"></label>
                    <div class="pf-field"><span>職位</span>
                        <div class="pf-readonly">${me.title ? `<span class="tm-badge tm-badge--title">${escapeHtml(me.title)}</span>` : '<span class="muted">沒有</span>'}</div>
                        <small class="pf-hint">${isCaptainRole(currentRole()) ? '到「設定 → 帳號」改。' : '由隊長設定。'}</small>
                    </div>
                    <div class="pf-field"><span>現役 / 退休</span>
                        <div class="pc-seg" role="radiogroup" aria-label="現役或退休">
                            ${[['active', '現役'], ['retired', '退休']].map(([key, label]) => `
                                <label class="pc-seg__btn${me.member_type === key ? ' is-active' : ''}"><input type="radio" name="member_type" value="${key}" ${me.member_type === key ? 'checked' : ''} onchange="pfSeg(this)" hidden>${label}</label>`).join('')}
                        </div>
                        <small class="pf-hint">退休的人在練球文是登記「會來」，不是請假。</small>
                    </div>
                </div>
                <div class="pf-field"><span>打的位置（可以選很多個）</span>
                    <div class="pf-positions">
                        ${TEAM_POSITIONS.map((p) => {
                            const { bg, ink } = teamPositionColor(p.key);
                            return `<label class="pf-pos" style="--pos-bg:${bg}; --pos-ink:${ink}"><input type="checkbox" name="positions" value="${p.key}" ${me.positions.includes(p.key) ? 'checked' : ''}><span>${p.label}</span></label>`;
                        }).join('')}
                    </div>
                </div>
                <label class="pf-field"><span>勵志短句</span><input name="motto" maxlength="60" value="${escapeHtml(me.motto)}" placeholder="例如：每一球都要救起來" oninput="pfCount(this, 60)">${counter('pf-motto', 60, me.motto)}</label>
                <label class="pf-field"><span>自我介紹</span><textarea name="intro" maxlength="600" rows="5" placeholder="從什麼時候開始打球、喜歡的球員、想對隊友說的話…" oninput="pfCount(this, 600)">${escapeHtml(me.intro)}</textarea>${counter('pf-intro', 600, me.intro)}</label>
                <div class="pf-field"><span>上線狀態</span>
                    <label class="pf-switch"><input type="checkbox" name="show_presence" ${me.show_presence ? 'checked' : ''}><span class="pf-switch__track"></span>
                        <span>讓大家看到我是上線、閒置還是離線</span></label>
                    <small class="pf-hint">關掉的話，別人看到你一律是離線；你自己還是看得到。</small>
                </div>
                <div class="pf-actions">
                    <span class="pf-unsaved" hidden>有還沒儲存的修改</span>
                    <button type="submit" class="court-btn court-btn--primary">儲存</button>
                </div>
            </section>
        </form>`;
}

function pfSeg(input) {
    input.closest('.pc-seg').querySelectorAll('.pc-seg__btn').forEach((btn) => btn.classList.toggle('is-active', btn.contains(input)));
}

function pfCount(input, max) {
    const count = input.parentElement.querySelector('.pf-count');
    if (count) count.textContent = `${input.value.length} / ${max}`;
}

async function saveProfile(event) {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('[type="submit"]');
    const body = {
        nickname: form.nickname.value, dept_year: form.dept_year.value,
        motto: form.motto.value, intro: form.intro.value,
        member_type: form.querySelector('[name="member_type"]:checked')?.value || 'active',
        positions: [...form.querySelectorAll('[name="positions"]:checked')].map((box) => box.value),
        show_presence: form.show_presence.checked,
    };
    await withButtonLoading(button, '儲存中', async () => {
        try {
            const me = await apiJson('/api/profile', { method: 'PUT', body });
            delete form.dataset.edited;
            form.querySelector('.pf-unsaved').hidden = true;
            teamProfileChanged(me);
            paintProfilePhoto(me);
            showToast('已儲存個人資料', 'success');
        } catch (error) {
            showToast(error.message, 'error');
        }
    });
}

// Someone's own profile changed: the roster, avatars and 練球 page follow.
function teamProfileChanged(me) {
    teamState.byName[me.username] = { ...(teamState.byName[me.username] || {}), ...me };
    teamState.members = teamState.members.map((m) => (m.username === me.username ? { ...m, ...me } : m));
    paintAvatars();
    paintNames();
    document.querySelector('.avatar .presence-dot')?.remove();
    paintTopbarAvatar();
    if (typeof sectionLoadState !== 'undefined') delete sectionLoadState.home; // 現役 / 退休 changes the leave form
    sendPresence();
}

// Square-crop in the browser (centre, 512 px), then upload.
function cropSquare(file, size = 512) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            const side = Math.min(img.naturalWidth, img.naturalHeight);
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = Math.min(size, side);
            canvas.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side,
                0, 0, canvas.width, canvas.height);
            URL.revokeObjectURL(url);
            canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('照片處理失敗'))), 'image/jpeg', 0.9);
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('讀不到這張照片')); };
        img.src = url;
    });
}

async function uploadAvatar(input) {
    const file = input.files?.[0];
    if (!file || teamState.avatarBusy) return;
    teamState.avatarBusy = true;
    const label = input.closest('label');
    label?.classList.add('is-loading');
    try {
        const blob = await cropSquare(file);
        const form = new FormData();
        form.append('file', blob, 'avatar.jpg');
        const me = await apiJson('/api/profile/avatar', { method: 'POST', body: form });
        teamProfileChanged(me);
        paintProfilePhoto(me);
        showToast('頭貼已更新', 'success');
    } catch (error) {
        showToast(error.message, 'error');
        label?.classList.remove('is-loading');
    } finally {
        teamState.avatarBusy = false;
    }
}

async function removeAvatar() {
    if (!(await uiConfirm('移除頭貼？'))) return;
    try {
        const me = await apiJson('/api/profile/avatar', { method: 'DELETE' });
        teamProfileChanged(me);
        paintProfilePhoto(me);
        showToast('頭貼已移除', 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
}
