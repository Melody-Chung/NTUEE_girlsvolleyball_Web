// ==========================================
// 2. Authentication & Account Management
// ==========================================

function openLogin() {
    document.getElementById('login-overlay').style.setProperty('display', 'flex', 'important');
    toggleAuthMode('login');
    if (matchMedia('(hover: hover)').matches) document.getElementById('username').focus(); // on phones the keyboard would jump up
}

// Something written in what is on screen and not sent yet.
function hasUnsentWork() {
    if (document.querySelector('dialog[open]') || document.querySelector('#mb-save-status[data-status="error"]')) return true;
    if (settingsState.dirty || document.querySelector('.pf-layout[data-edited]')) return true;
    return [...document.querySelectorAll('.content-section input:not([type]), .content-section input[type="text"], .content-section textarea')]
        .some((field) => field.offsetParent && field.value.trim() && field.value !== field.defaultValue);
}

function closeLogin() {
    const overlay = document.getElementById('login-overlay');
    overlay.style.setProperty('display', 'none', 'important');
    if (overlay.closest('dialog')) document.body.append(overlay);
    if (!currentRole()) uiPendingPage = '';
    if (AppSession.expired && !currentRole()) location.reload(); // carry on as a visitor
}

function toggleAuthMode(mode) {
    const loginForm = document.getElementById('login-form-container');
    const registerForm = document.getElementById('register-form-container');
    const errorMsg = document.getElementById('login-error');
    const regMsg = document.getElementById('reg-message');

    if (errorMsg) errorMsg.style.display = 'none';
    document.querySelectorAll('.login-card .is-wrong').forEach((field) => { field.classList.remove('is-wrong'); field.removeAttribute('aria-invalid'); });
    if (regMsg) regMsg.innerText = '';

    if (!loginForm || !registerForm) {
        console.error("找不到登入或註冊表單。");
        return;
    }

    document.getElementById('register-done').style.display = 'none';
    if (mode === 'login') {
        loginForm.style.display = 'block';
        registerForm.style.display = 'none';
    } else {
        loginForm.style.display = 'none';
        registerForm.style.display = 'block';
    }
}

// It didn't work: the card shakes its head, and the fields to check turn red until they are typed in again.
function shakeCard(message, wrongIds = []) {
    const card = message.closest('.login-card');
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        card.animate([0, -10, 9, -7, 5, -2, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 420, easing: 'ease-out' });
        navigator.vibrate?.(60); // phones that can
    }
    const fields = wrongIds.map((id) => document.getElementById(id));
    const clear = () => fields.forEach((field) => { field.classList.remove('is-wrong'); field.removeAttribute('aria-invalid'); });
    fields.forEach((field) => {
        field.classList.add('is-wrong');
        field.setAttribute('aria-invalid', 'true');
        field.addEventListener('input', clear, { once: true });
    });
}

function togglePasswordVisibility(inputId, button) {
    const input = document.getElementById(inputId);
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.querySelector('i').className = `far ${show ? 'fa-eye-slash' : 'fa-eye'}`;
    button.setAttribute('aria-label', show ? '隱藏密碼' : '顯示密碼');
    button.title = show ? '隱藏密碼' : '顯示密碼';
}

async function handleRegister() {
    const username = document.getElementById('reg-username').value.trim();
    const password = document.getElementById('reg-password').value;
    const messageEl = document.getElementById('reg-message');
    const setMessage = (text, ok, wrongIds = []) => {
        messageEl.className = `auth-message ${ok ? 'is-success' : 'is-error'}`;
        messageEl.innerText = text;
        if (!ok) shakeCard(messageEl, wrongIds);
    };

    const empty = [!username && 'reg-username', !password && 'reg-password'].filter(Boolean);
    if (empty.length) return setMessage(empty.length > 1 ? '請填姓名和密碼。' : username ? '還沒填密碼。' : '還沒填姓名。', false, empty);

    try {
        const data = await apiJson('/api/register', { method: 'POST', body: { username, password } });
        document.getElementById('reg-password').value = '';
        if (!data.first_captain) { // nothing more to do until a captain says yes, so say that instead of asking to log in
            document.getElementById('username').value = username;
            document.getElementById('reg-done-name').textContent = username;
            document.getElementById('register-form-container').style.display = 'none';
            document.getElementById('register-done').style.display = 'block';
            document.querySelector('#register-done button').focus();
            return;
        }
        setMessage(data.message, true);
        AppSession.needsSetup = false;
        setTimeout(() => {
            toggleAuthMode('login');
            document.getElementById('username').value = username;
            document.getElementById('login-password').focus();
        }, 1200);
    } catch (error) {
        setMessage(error.message, false, error.payload?.field ? [`reg-${error.payload.field}`] : []);
    }
}

async function handleLogin() {
    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('login-password').value;
    const remember = document.getElementById('login-remember')?.checked ?? true;
    const errorMsg = document.getElementById('login-error');

    const empty = [!username && 'username', !password && 'login-password'].filter(Boolean);
    if (empty.length) {
        errorMsg.innerText = empty.length > 1 ? '請填帳號和密碼。' : username ? '還沒填密碼。' : '還沒填帳號。';
        errorMsg.style.display = 'block';
        shakeCard(errorMsg, empty);
        document.getElementById(empty[0]).focus();
        return;
    }

    const button = document.querySelector('#login-form-container button[type="submit"]');
    button.disabled = true;
    try {
        const data = await apiJson('/api/login', { method: 'POST', body: { username, password, remember } });
        AppSession.user = data.user;
        AppSession.csrf = data.csrf_token || AppSession.csrf;
        const resumed = AppSession.expired && AppSession.lastName === data.user.username;
        AppSession.expired = false;
        AppSession.lastName = data.user.username;
        errorMsg.style.display = 'none';
        document.getElementById('login-password').value = '';
        closeLogin();
        applyLoginUI(data.user.username, data.user.role, { skipReload: true });
        if (resumed && hasUnsentWork()) { // stay exactly where they were
            if (document.querySelector('#mb-save-status[data-status="error"]')) savePracticeMenu();
            showToast('登入好了，剛才寫的都還在。', 'success');
            return;
        }
        resetSectionLoadState();
        const target = uiPendingPage || sessionStorage.getItem(LAST_SECTION_KEY) || 'home';
        uiPendingPage = '';
        showSection(target);
        if (data.user.role === 'captain') checkLotteryReminder();
        if (data.user.temp_password) openChangePassword(password);
        else showToast(`嗨，${data.user.username}！`, 'success');
    } catch (error) {
        errorMsg.innerText = error.message;
        errorMsg.style.display = 'block';
        shakeCard(errorMsg, error.status === 401 ? ['username', 'login-password'] : []); // not when it is the network or a waiting account
        document.getElementById('login-password').select();
    } finally {
        button.disabled = false;
    }
}

/**
 * Apply UI changes after login (manual or restored session).
 */
function applyLoginUI(username, role, options = {}) {
    document.getElementById('guest-zone').style.display = 'none';
    document.getElementById('user-zone').style.display = 'flex';
    document.getElementById('display-avatar').innerText = username.charAt(0).toUpperCase();
    const nameEl = document.getElementById('display-username');
    if (nameEl) nameEl.innerText = username;

    const roleDisplay = document.getElementById('display-role');
    if (roleDisplay) {
        roleDisplay.innerText = role === 'captain' ? '隊長' : '隊員';
        roleDisplay.classList.toggle('captain', role === 'captain');
    }
    refreshUIByRole(role);
    if (typeof paintTopbarAvatar === 'function') paintTopbarAvatar();
    if (typeof startNotifications === 'function') startNotifications();
    if (typeof startPresence === 'function') startPresence();
    if (typeof startGameInvites === 'function') startGameInvites();
    if (options.skipReload) return;

    resetSectionLoadState();
    const activeSection = sessionStorage.getItem(LAST_SECTION_KEY) || 'home';
    ensureSectionDataLoaded(activeSection, { force: true }).catch((error) => {
        console.error(`Failed to load active section data for ${activeSection}`, error);
    });
}

async function handleLogout() {
    try {
        await apiJson('/api/logout', { method: 'POST' });
    } catch (error) {
        console.warn('logout failed', error);
    }
    sessionStorage.removeItem(LAST_SECTION_KEY);
    location.replace(location.pathname); // without the #page: a members' page would ask to sign in right away
}

function openSetupWizard() {
    openLogin();
    toggleAuthMode('register');
    const title = document.querySelector('#register-form-container h3');
    if (title) title.innerText = '建立第一個管理員帳號';
    const hint = document.getElementById('reg-setup-hint');
    if (hint) hint.hidden = false;
}

function toggleAvatarMenu(event) {
    event.stopPropagation(); 
    const menu = document.getElementById('avatarMenu');
    if(menu) menu.classList.toggle('active');
}

window.onclick = function(event) {
    if (!event.target.closest('.avatar-dropdown-container')) {
        const dropdowns = document.getElementsByClassName("avatar-dropdown-menu");
        for (let i = 0; i < dropdowns.length; i++) {
            if (dropdowns[i].classList.contains('active')) {
                dropdowns[i].classList.remove('active');
            }
        }
    }
}


// ==========================================
// 3. Captain Panel: Role & User Management
// ==========================================

const memberAdmin = { users: [] };

async function loadPendingUsers() {
    const container = document.getElementById('pending-users-container');
    if (!container) return;
    try {
        const users = await apiJson('/api/pending_users');
        container.closest('.settings-card').hidden = !users.length;
        container.innerHTML = `<ul class="member-list">${users.map((user) => `
            <li class="member-row">
                <div class="member-row__who">
                    ${userAvatar(user.username)}
                    <div><strong>${escapeHtml(user.username)}</strong><small>${user.created_at ? `${shortDateLabel(String(user.created_at).slice(0, 10))}申請` : '等待審核'}</small></div>
                </div>
                <div class="member-row__actions">
                    <button type="button" class="court-btn" onclick="approveUser(${Number(user.id)}, 'reject')">拒絕</button>
                    <button type="button" class="court-btn court-btn--primary" onclick="approveUser(${Number(user.id)}, 'approve')">通過</button>
                </div>
            </li>`).join('')}</ul>`;
    } catch (error) {
        container.innerHTML = `<p class="panel-placeholder panel-placeholder--error">${escapeHtml(error.message)}</p>`;
    }
}

async function approveUser(userId, action) {
    if (action !== 'approve' && !(await uiConfirm('拒絕這個申請？這個帳號會被刪除，對方要重新註冊。', { ok: '拒絕', danger: true }))) return;
    try {
        await apiJson('/api/approve_user', { method: 'POST', body: { user_id: userId, action } });
        showToast(action === 'approve' ? '已通過，現在可以登入了' : '已拒絕', 'success');
        loadPendingUsers();
        loadTeamMembers();
        loadTeamDirectory().catch(() => {});
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function loadTeamMembers() {
    const container = document.getElementById('team-members-container');
    if (!container) return;
    try {
        memberAdmin.users = await apiJson('/api/team_members');
    } catch (error) {
        container.innerHTML = `<p class="panel-placeholder panel-placeholder--error">${escapeHtml(error.message)}</p>`;
        return;
    }
    const rank = (user) => (user.member_type === 'retired' ? 2 : (user.role === 'captain' ? 0 : 1));
    const users = [...memberAdmin.users].sort((a, b) => rank(a) - rank(b) || a.username.localeCompare(b.username, 'zh-Hant'));
    container.innerHTML = `<ul class="member-list">${users.map((user) => `
        <li><button type="button" class="member-row member-row--open" onclick="editMember(${Number(user.id)})">
            <span class="member-row__who">
                ${userAvatar(user.username)}
                <span><strong>${escapeHtml(displayName(user.username))}${user.username === getCurrentUsername() ? '（你）' : ''}</strong>
                    <small>${user.last_login_at ? `${shortDateLabel(String(user.last_login_at).slice(0, 10))}登入過` : '還沒登入過'}</small></span>
            </span>
            <span class="member-row__tags">
                ${user.title ? `<span class="tag">${escapeHtml(user.title)}</span>` : ''}
                ${user.member_type === 'retired' ? '<span class="tag">退休</span>' : ''}
                ${user.role === 'captain' ? '<span class="tag tag--accent">可管理網站</span>' : ''}
                <i class="fas fa-chevron-right"></i>
            </span>
        </button></li>`).join('')}</ul>`;
}

// One dialog per person: title, active / retired, permission, delete.
function editMember(userId) {
    const user = memberAdmin.users.find((item) => Number(item.id) === Number(userId));
    if (!user) return;
    const self = user.username === getCurrentUsername();
    const type = user.member_type === 'retired' ? 'retired' : 'active';
    const choice = (label, name, options, value, hint) => `<fieldset class="chip-field"><legend>${label}</legend><div class="chip-row">${options.map(([key, text]) => `
        <label class="chip"><input type="radio" name="${name}" value="${key}" ${key === value ? 'checked' : ''}><span>${text}</span></label>`).join('')}</div>${hint ? `<p class="chip-field__hint">${hint}</p>` : ''}</fieldset>`;
    uiSheet({
        title: displayName(user.username),
        lead: `帳號：${user.username}`,
        html: `
            <label class="sheet-field"><span>職位（可以不填）</span><input name="title" maxlength="20" list="member-titles" value="${escapeHtml(user.title || '')}" placeholder="例如：總務、器材"></label>
            <datalist id="member-titles">${TEAM_TITLES.map((title) => `<option value="${title}"></option>`).join('')}</datalist>
            ${choice('身分', 'member_type', [['active', '現役'], ['retired', '退休']], type, '退休的人來練球是登記「會來」，不用請假。')}
            ${choice('權限', 'role', [['member', '一般隊員'], ['captain', '可管理網站']], user.role === 'captain' ? 'captain' : 'member', '可管理網站的人能改設定、管理帳號、編輯場地和公告。')}
            ${self ? '' : `<p class="sheet-note">忘記密碼了？<button type="button" class="link-btn" onclick="this.closest('dialog').close(); resetMemberPassword(${Number(user.id)})">幫這個帳號重設密碼</button></p>`}`,
        extra: self ? null : { label: '刪除帳號', danger: true, run: () => deleteUser(user) },
        onSubmit: async (form) => {
            const title = form.elements.title.value.trim();
            const memberType = form.elements.member_type.value;
            const role = form.elements.role.value;
            if (role !== user.role && self && !(await uiConfirm('拿掉自己的管理權限？之後要請其他隊長幫你加回來。', { ok: '拿掉', danger: true }))) return false;
            try {
                if (title !== (user.title || '')) await apiJson(`/api/team/${encodeURIComponent(user.username)}/title`, { method: 'PUT', body: { title } });
                if (memberType !== type) await apiJson('/api/update_member_type', { method: 'POST', body: { user_id: user.id, member_type: memberType } });
                if (role !== user.role) await apiJson('/api/update_role', { method: 'POST', body: { user_id: user.id, new_role: role } });
            } finally {
                loadTeamMembers();
                loadTeamDirectory().catch(() => {});
            }
            if (self) AppSession.user.member_type = memberType;
            showToast('已儲存', 'success');
            if (self && role !== user.role) location.reload();
            return true;
        },
    });
}

// Someone forgot their password: the captain passes on a temporary one, and they pick a new one after logging in.
async function resetMemberPassword(userId) {
    const user = memberAdmin.users.find((item) => Number(item.id) === Number(userId));
    if (!user || !(await uiConfirm(`重設「${displayName(user.username)}」的密碼？原本的密碼會失效，已登入的裝置也會登出。`, { ok: '重設' }))) return;
    try {
        const { password } = await apiJson('/api/reset_password', { method: 'POST', body: { user_id: user.id } });
        uiSheet({
            title: '臨時密碼',
            lead: `傳給「${displayName(user.username)}」，登入後會請對方換成自己的密碼。`,
            html: `<div class="temp-password"><span>${escapeHtml(password)}</span><button type="button" class="court-btn" onclick="copyText('${escapeHtml(password)}')"><i class="far fa-copy"></i> 複製</button></div>
                <p class="muted sheet-note">關掉後就看不到了；沒記到的話再重設一次就好。</p>`,
            ok: '',
        });
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function deleteUser(user) {
    if (!(await uiConfirm(`刪除「${displayName(user.username)}」的帳號？刪掉就救不回來。如果只是不打了，把身分改成「退休」就好。`))) return false;
    await apiJson('/api/delete_user', { method: 'POST', body: { user_id: user.id } });
    showToast('已刪除帳號', 'success');
    loadTeamMembers();
    loadTeamDirectory().catch(() => {});
    return true;
}


// ==========================================
// 7. Change Password Feature
// ==========================================
function openChangePassword(temporary = '') {
    const card = document.getElementById('change-password-overlay');
    const isTemp = Boolean(AppSession.user?.temp_password);
    card.querySelector('h3').textContent = isTemp ? '設定自己的密碼' : '更改密碼';
    document.getElementById('cp-lead').hidden = !isTemp;
    card.querySelector('.close-btn').textContent = isTemp ? '之後再說' : '取消';
    document.getElementById('old-password').closest('.password-wrapper').hidden = Boolean(temporary); // just typed it
    document.getElementById('change-password-overlay').style.setProperty('display', 'flex', 'important');
    document.getElementById('cp-message').innerText = '';
    document.getElementById('old-password').value = temporary;
    document.getElementById('new-password').value = '';
    if (matchMedia('(hover: hover)').matches) document.getElementById(temporary ? 'new-password' : 'old-password').focus();
    
    // 自動關閉頭像下拉選單
    const menu = document.getElementById('avatarMenu');
    if(menu) menu.classList.remove('active');
}

function closeChangePassword() {
    document.getElementById('change-password-overlay').style.setProperty('display', 'none', 'important');
}

async function submitChangePassword(event) {
    const oldPassword = document.getElementById('old-password').value;
    const newPassword = document.getElementById('new-password').value;
    const messageEl = document.getElementById('cp-message');
    const fail = (text, wrongIds = []) => { messageEl.className = 'auth-message is-error'; messageEl.innerText = text; shakeCard(messageEl, wrongIds); };
    const empty = [!oldPassword && 'old-password', !newPassword && 'new-password'].filter(Boolean);
    if (empty.length) return fail(empty.length > 1 ? '請填目前密碼和新密碼。' : oldPassword ? '還沒填新密碼。' : '還沒填目前密碼。', empty);
    messageEl.innerText = '';
    await withButtonLoading(event.target.querySelector('button[type="submit"]'), '更新中', async () => {
        try {
            const data = await apiJson('/api/change_password', { method: 'POST', body: { old_password: oldPassword, new_password: newPassword } });
            if (data.csrf_token) AppSession.csrf = data.csrf_token;
            if (AppSession.user) AppSession.user.temp_password = false;
            closeChangePassword();
            showToast('密碼已更新，其他裝置會自動登出。', 'success', 5000);
        } catch (error) {
            fail(error.message, error.payload?.field ? [`${error.payload.field}-password`] : []);
        }
    });
}
// Enter-to-submit is handled by the <form> elements in partials/auth_modals.html.
