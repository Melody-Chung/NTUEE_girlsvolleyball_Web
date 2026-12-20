// ==========================================
// 2. Authentication & Account Management
// ==========================================

function openLogin() {
    document.getElementById('login-overlay').style.setProperty('display', 'flex', 'important');
    toggleAuthMode('login'); 
}

function closeLogin() {
    document.getElementById('login-overlay').style.setProperty('display', 'none', 'important');
}

function toggleAuthMode(mode) {
    const loginForm = document.getElementById('login-form-container');
    const registerForm = document.getElementById('register-form-container');
    const errorMsg = document.getElementById('login-error');
    const regMsg = document.getElementById('reg-message');

    if (errorMsg) errorMsg.style.display = 'none';
    if (regMsg) regMsg.innerText = '';

    if (!loginForm || !registerForm) {
        console.error("找不到登入或註冊表單。");
        return;
    }

    if (mode === 'login') {
        loginForm.style.display = 'block';
        registerForm.style.display = 'none';
    } else {
        loginForm.style.display = 'none';
        registerForm.style.display = 'block';
    }
}

function togglePasswordVisibility(inputId, spanElement) {
    const passwordInput = document.getElementById(inputId);
    const iconElement = spanElement.querySelector('i');
    
    if (passwordInput.type === 'password') {
        passwordInput.type = 'text';
        iconElement.classList.remove('fa-eye-slash');
        iconElement.classList.add('fa-eye');
    } else {
        passwordInput.type = 'password';
        iconElement.classList.remove('fa-eye');
        iconElement.classList.add('fa-eye-slash');
    }
}

async function handleRegister() {
    const username = document.getElementById('reg-username').value.trim();
    const password = document.getElementById('reg-password').value;
    const messageEl = document.getElementById('reg-message');
    const setMessage = (text, ok) => {
        messageEl.className = `auth-message ${ok ? 'is-success' : 'is-error'}`;
        messageEl.innerText = text;
    };

    if (!username || !password) return setMessage('請填寫所有欄位。', false);

    try {
        const data = await apiJson('/api/register', { method: 'POST', body: { username, password } });
        setMessage(data.message, true);
        document.getElementById('reg-password').value = '';
        if (data.first_captain) AppSession.needsSetup = false;
        setTimeout(() => {
            toggleAuthMode('login');
            document.getElementById('username').value = username;
            document.getElementById('login-password').focus();
        }, 1500);
    } catch (error) {
        setMessage(error.message || '註冊失敗。', false);
    }
}

async function handleLogin() {
    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('login-password').value;
    const remember = document.getElementById('login-remember')?.checked ?? true;
    const errorMsg = document.getElementById('login-error');

    if (!username || !password) {
        errorMsg.innerText = '請輸入姓名與密碼。';
        errorMsg.style.display = 'block';
        return;
    }

    try {
        const data = await apiJson('/api/login', { method: 'POST', body: { username, password, remember } });
        AppSession.user = data.user;
        AppSession.csrf = data.csrf_token || AppSession.csrf;
        errorMsg.style.display = 'none';
        document.getElementById('login-password').value = '';
        closeLogin();
        applyLoginUI(data.user.username, data.user.role);
        showSection(sessionStorage.getItem(LAST_SECTION_KEY) || 'home');
        if (data.user.role === 'captain') checkLotteryReminder();
        showToast(`歡迎回來，${data.user.username}！`, 'success');
    } catch (error) {
        errorMsg.innerText = error.message || '登入失敗。';
        errorMsg.style.display = 'block';
        document.getElementById('login-password').value = '';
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
    location.reload();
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

async function loadPendingUsers() {
    const container = document.getElementById('pending-users-container');
    if (!container) return;
    
    try {
        const response = await fetch('/api/pending_users');
        const users = await response.json();
        
        if (users.length === 0) {
            container.innerHTML = '<p style="text-align:center; color:var(--text-muted); padding: 20px;">目前沒有待審核申請。</p>';
            return;
        }
        
        let html = '<ul class="member-list">';
        users.forEach(user => {
            html += `
                <li class="member-row">
                    <div class="member-row__who">
                        <span class="member-avatar">${escapeHtml(user.username.charAt(0).toUpperCase())}</span>
                        <div><strong>${escapeHtml(user.username)}</strong><small>${user.created_at ? `申請於 ${escapeHtml(String(user.created_at).slice(0, 10))}` : '等待審核'}</small></div>
                    </div>
                    <div class="member-row__actions">
                        <button onclick="approveUser(${Number(user.id)}, 'approve')" class="primary-btn-sm">通過</button>
                        <button onclick="approveUser(${Number(user.id)}, 'reject')" class="danger-btn-sm">拒絕</button>
                    </div>
                </li>
            `;
        });
        html += '</ul>';
        container.innerHTML = html;
        
    } catch (error) {
        container.innerHTML = '<p style="text-align:center; color:var(--danger-color);">資料載入失敗。</p>';
    }
}

async function approveUser(userId, action) {
    if (!confirm(`確定要${action === 'approve' ? '通過' : '拒絕'}這位使用者嗎？`)) return;
    
    try {
        const response = await fetch('/api/approve_user', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user_id: userId, action: action })
        });
        
        if (response.ok) {
            loadPendingUsers(); 
            loadTeamMembers();
        } else {
            alert('操作失敗。');
        }
    } catch (error) {
        console.error('Error:', error);
    }
}

async function loadTeamMembers() {
    const container = document.getElementById('team-members-container');
    if (!container) return;
    
    try {
        const response = await fetch('/api/team_members');
        const users = await response.json();
        
        if (users.length === 0) {
            container.innerHTML = '<p style="text-align:center; color:var(--text-muted); padding: 20px;">目前沒有其他隊員。</p>';
            return;
        }
        
        let html = '<ul class="member-list">';
        users.forEach(user => {
            const isCaptain = user.role === 'captain' ? 'selected' : '';
            const isMember = user.role === 'member' ? 'selected' : '';
            const isSelf = user.username === getCurrentUsername();
            html += `
                <li class="member-row">
                    <div class="member-row__who">
                        ${typeof userAvatar === 'function' ? userAvatar(user.username) : `<span class="member-avatar">${escapeHtml(user.username.charAt(0).toUpperCase())}</span>`}
                        <div><strong>${escapeHtml(typeof displayName === 'function' ? displayName(user.username) : user.username)}${isSelf ? '（你）' : ''}</strong><small>${user.last_login_at ? `最近登入 ${escapeHtml(String(user.last_login_at).slice(0, 10))}` : '尚未登入過'}</small></div>
                    </div>
                    <div class="member-row__actions">
                        <input class="member-row__title" value="${escapeHtml(user.title || '')}" maxlength="20" list="member-titles" placeholder="職位"
                            aria-label="職位" data-was="${escapeHtml(user.title || '')}" onchange="changeMemberTitle('${escapeHtml(user.username)}', this)"
                            onkeydown="if (event.key === 'Enter') this.blur()">
                        <select onchange="changeMemberType(${Number(user.id)}, this.value)" aria-label="隊員身分">
                            <option value="active" ${user.member_type !== 'retired' ? 'selected' : ''}>現役</option>
                            <option value="retired" ${user.member_type === 'retired' ? 'selected' : ''}>退休</option>
                        </select>
                        <select onchange="changeUserRole(${Number(user.id)}, this.value)" aria-label="角色">
                            <option value="member" ${isMember}>隊員</option>
                            <option value="captain" ${isCaptain}>隊長</option>
                        </select>
                        <button onclick="deleteUser(${Number(user.id)})" class="danger-btn-sm" ${isSelf ? 'disabled title="不能刪除自己"' : ''}>刪除</button>
                    </div>
                </li>
            `;
        });
        html += '</ul>';
        html += `<datalist id="member-titles">${(typeof TEAM_TITLES !== 'undefined' ? TEAM_TITLES : []).map((t) => `<option value="${t}"></option>`).join('')}</datalist>`;
        html += '<p class="member-list__hint">職位（隊長、器材…）只有隊長能在這裡改，大家會在隊員頁和自己的個人資料看到。</p>';
        container.innerHTML = html;
        
    } catch (error) {
        container.innerHTML = '<p style="text-align:center; color:var(--danger-color);">名單載入失敗。</p>';
    }
}

async function changeMemberTitle(username, input) {
    const title = input.value.trim();
    if (title === input.dataset.was) return;
    try {
        const res = await apiJson(`/api/team/${encodeURIComponent(username)}/title`, { method: 'PUT', body: { title } });
        input.value = res.title;
        input.dataset.was = res.title;
        if (typeof teamState !== 'undefined' && teamState.byName[username]) {
            teamState.byName[username].title = res.title;
            teamState.members = teamState.members.map((m) => (m.username === username ? { ...m, title: res.title } : m));
        }
        showToast(res.title ? `職位已改成「${res.title}」` : '已清掉職位', 'success');
    } catch (error) {
        input.value = input.dataset.was;
        showToast(error.message || '更新失敗。', 'error');
    }
}

async function changeMemberType(userId, memberType) {
    try {
        await apiJson('/api/update_member_type', { method: 'POST', body: { user_id: userId, member_type: memberType } });
        showToast(memberType === 'retired' ? '已設為退休隊員。' : '已設為現役隊員。', 'success');
        if (userId === AppSession.user?.id) AppSession.user.member_type = memberType;
    } catch (error) {
        showToast(error.message || '更新失敗。', 'error');
        loadTeamMembers();
    }
}

async function deleteUser(userId) {
    if (!confirm('確定要永久刪除此帳號嗎？')) return;
    
    try {
        const response = await fetch('/api/delete_user', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user_id: userId })
        });
        
        const data = await response.json().catch(() => ({}));
        if (response.ok) {
            showToast('已刪除帳號。', 'success');
            loadTeamMembers();
        } else {
            alert(data.error || '刪除使用者失敗。');
        }
    } catch (error) {
        console.error('Error:', error);
    }
}

async function changeUserRole(userId, newRole) {
    if (!confirm(`確定要把這位使用者的身分改成${newRole === 'captain' ? '隊長' : '隊員'}嗎？`)) {
        loadTeamMembers(); 
        return;
    }
    
    try {
        const response = await fetch('/api/update_role', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user_id: userId, new_role: newRole })
        });
        
        const data = await response.json().catch(() => ({}));
        if (response.ok) {
            showToast(`身分已更新為${newRole === 'captain' ? '隊長' : '隊員'}。`, 'success');
        } else {
            alert(data.error || '更新身分失敗。');
        }
        loadTeamMembers();
    } catch (error) {
        console.error('Error updating role:', error);
    }
}


// ==========================================
// 7. Change Password Feature
// ==========================================
function openChangePassword() {
    document.getElementById('change-password-overlay').style.setProperty('display', 'flex', 'important');
    document.getElementById('cp-message').innerText = '';
    document.getElementById('old-password').value = '';
    document.getElementById('new-password').value = '';
    
    // 自動關閉頭像下拉選單
    const menu = document.getElementById('avatarMenu');
    if(menu) menu.classList.remove('active');
}

function closeChangePassword() {
    document.getElementById('change-password-overlay').style.setProperty('display', 'none', 'important');
}

async function submitChangePassword(trigger) {
    const oldPassword = document.getElementById('old-password').value;
    const newPassword = document.getElementById('new-password').value;
    const messageEl = document.getElementById('cp-message');
    
    // 從 LocalStorage 抓取當前登入的帳號
    const username = getCurrentUsername();

    if (!oldPassword || !newPassword) {
        messageEl.style.color = '#ff4757';
        messageEl.innerText = '請填寫所有欄位。';
        return;
    }

    // 按鈕顯示讀取中
    const btn = getActionButton(trigger);
    const originalText = btn ? btn.innerText : '';
    if (btn) {
        btn.innerText = '更新中...';
        btn.disabled = true;
    }

    try {
        const response = await fetch('/api/change_password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ old_password: oldPassword, new_password: newPassword })
        });
        
        const data = await response.json();

        if (response.ok) {
            if (data.csrf_token) AppSession.csrf = data.csrf_token;
            messageEl.style.color = '#2ecc71';
            messageEl.innerText = '密碼更新成功！其他裝置已自動登出。';
            setTimeout(() => {
                closeChangePassword();
            }, 1500);
        } else {
            messageEl.style.color = '#ff4757';
            messageEl.innerText = data.error || '密碼更新失敗。';
        }
    } catch (error) {
        console.error('Error:', error);
        messageEl.style.color = '#ff4757';
        messageEl.innerText = '伺服器連線失敗。';
    } finally {
        if (btn) {
            btn.innerText = originalText;
            btn.disabled = false;
        }
    }
}
// Enter-to-submit is handled by the <form> elements in partials/auth_modals.html.
