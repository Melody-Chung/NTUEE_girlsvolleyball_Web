// ==========================================
// 系統設定 (captains only)
// ==========================================

const settingsState = {
    loaded: false,
    tab: sessionStorage.getItem('vbt_settings_tab') || 'team',
    config: null,
    secrets: { ntu_passwords: {}, fb_page_token: false },
    schedule: {},
    recentRuns: [],
    dirty: false,
};

const SETTINGS_TABS = [
    { key: 'members', label: '帳號' },
    { key: 'team', label: '球隊資訊' },
    { key: 'venue', label: '場地與投籤' },
    { key: 'accounts', label: '台大場租帳號' },
    { key: 'automation', label: '自動化' },
    { key: 'google', label: 'Google 與 YouTube' },
    { key: 'facebook', label: 'Facebook' },
    { key: 'security', label: '安全' },
];

const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];

function settingsValue(path) {
    return path.split('.').reduce((obj, key) => (obj == null ? undefined : obj[key]), settingsState.config);
}

function setSettingsValue(path, value) {
    const keys = path.split('.');
    let target = settingsState.config;
    keys.slice(0, -1).forEach((key) => { target = target[key]; });
    target[keys[keys.length - 1]] = value;
    markSettingsDirty();
}

function markSettingsDirty() {
    settingsState.dirty = true;
    const bar = document.getElementById('settings-savebar');
    if (bar) bar.classList.add('is-dirty');
}

async function loadSettingsPage(force = false) {
    const root = document.getElementById('settings-root');
    if (!root) return;
    if (!isCaptainRole()) {
        root.innerHTML = '<p class="panel-placeholder">只有隊長可以修改系統設定。</p>';
        return;
    }
    if (settingsState.loaded && !force) {
        renderSettingsPage();
        showSettingsContacts();
        return;
    }
    root.innerHTML = '<div class="skeleton skeleton--card"></div>';
    try {
        const data = await apiJson('/api/settings');
        applySettingsPayload(data);
        settingsState.loaded = true;
        renderSettingsPage();
        showSettingsContacts();
    } catch (error) {
        root.innerHTML = loadFailedHtml(error.message, 'loadSettingsPage(true)');
    }
}

// 「編輯聯絡資訊」in the footer opens this page at the contacts.
function showSettingsContacts() {
    if (!settingsState.showContacts) return;
    settingsState.showContacts = false;
    const rows = document.querySelector('#settings-root .contact-rows');
    rows?.scrollIntoView({ block: 'center' });
    rows?.querySelector('input')?.focus({ preventScroll: true });
}

function applySettingsPayload(data) {
    settingsState.config = data.config;
    settingsState.secrets = data.secrets || settingsState.secrets;
    settingsState.schedule = data.schedule || {};
    settingsState.recentRuns = data.recent_runs || [];
    settingsState.dirty = false;
}

function switchSettingsTab(key) {
    settingsState.tab = key;
    sessionStorage.setItem('vbt_settings_tab', key);
    renderSettingsPage();
}

function renderSettingsPage() {
    const root = document.getElementById('settings-root');
    if (!root || !settingsState.config) return;
    const tabs = SETTINGS_TABS.map((tab) => `
        <button type="button" class="settings-tab${settingsState.tab === tab.key ? ' active' : ''}" onclick="switchSettingsTab('${tab.key}')">${tab.label}</button>
    `).join('');
    const renderers = {
        members: renderMemberSettings,
        team: renderTeamSettings,
        venue: renderVenueSettings,
        accounts: renderAccountSettings,
        automation: renderAutomationSettings,
        google: renderGoogleSettings,
        facebook: renderFacebookSettings,
        security: renderSecuritySettings,
    };
    const body = (renderers[settingsState.tab] || renderTeamSettings)();
    root.innerHTML = `
        <div class="settings-layout">
            <nav class="settings-tabs" role="tablist">${tabs}</nav>
            <div class="settings-body">${body}</div>
        </div>
        <div class="settings-savebar${settingsState.dirty ? ' is-dirty' : ''}" id="settings-savebar">
            <span class="settings-savebar__hint">有還沒儲存的修改</span>
            <button type="button" class="court-btn court-btn--ghost" onclick="loadSettingsPage(true)">放棄修改</button>
            <button type="button" class="court-btn court-btn--primary" onclick="saveSettings(this)">儲存</button>
        </div>
    `;
    const nav = root.querySelector('.settings-tabs');
    const activeTab = nav.querySelector('.active');
    if (activeTab) nav.scrollLeft = activeTab.offsetLeft - (nav.clientWidth - activeTab.offsetWidth) / 2;
    root.querySelectorAll('[data-path]').forEach((input) => {
        const eventName = input.type === 'checkbox' || input.tagName === 'SELECT' ? 'change' : 'input';
        input.addEventListener(eventName, () => {
            let value = input.type === 'checkbox' ? input.checked : input.value;
            if (input.dataset.type === 'int') value = Number.parseInt(value, 10) || 0;
            if (input.dataset.type === 'float') value = Number.parseFloat(value) || 0;
            if (input.dataset.type === 'list') value = String(value).split(/[,，\n]/).map((item) => item.trim()).filter(Boolean);
            setSettingsValue(input.dataset.path, value);
        });
    });
}

// 帳號: sign-up approvals and the roster (roles, active / retired).
function renderMemberSettings() {
    setTimeout(() => {
        loadPendingUsers();
        loadTeamMembers();
    }, 0);
    return card('等待審核', '<div id="pending-users-container"><div class="skeleton"></div></div>',
        '通過後就可以登入。')
        + card('隊員帳號', '<div id="team-members-container"><div class="skeleton skeleton--card"></div></div>',
            '點一個人就能改職位、身分和權限。');
}

// --- small form helpers ---------------------------------------------------

function field(label, inner, hint = '') {
    return `<label class="settings-field"><span class="settings-field__label">${label}</span>${inner}${hint ? `<small class="settings-field__hint">${hint}</small>` : ''}</label>`;
}

function textInput(path, { placeholder = '', type = 'text', dataType = '' } = {}) {
    const value = settingsValue(path);
    const shown = Array.isArray(value) ? value.join(', ') : (value ?? '');
    return `<input type="${type}" data-path="${path}" ${dataType ? `data-type="${dataType}"` : ''} value="${escapeHtml(String(shown))}" placeholder="${escapeHtml(placeholder)}">`;
}

function contactRow(label, namePath, linkPath, namePlaceholder, linkPlaceholder) {
    const nameInput = textInput(namePath, { placeholder: namePlaceholder }).replace('<input ', `<input aria-label="${label}${namePlaceholder}" `);
    const linkInput = textInput(linkPath, { placeholder: linkPlaceholder, type: 'url' }).replace('<input ', `<input aria-label="${label}連結" `);
    return `<div class="contact-rows__row" role="row"><span class="contact-rows__who" role="rowheader">${label}</span>${nameInput}${linkInput}</div>`;
}

function numberInput(path, min, max, step = 1) {
    return `<input type="number" data-path="${path}" data-type="${step === 1 ? 'int' : 'float'}" min="${min}" max="${max}" step="${step}" value="${escapeHtml(String(settingsValue(path) ?? ''))}">`;
}

function toggleInput(path, label) {
    return `<label class="settings-toggle"><input type="checkbox" data-path="${path}" ${settingsValue(path) ? 'checked' : ''}><span>${label}</span></label>`;
}

function card(title, content, description = '') {
    return `<section class="settings-card"><header><h3>${title}</h3>${description ? `<p>${description}</p>` : ''}</header>${content}</section>`;
}

// --- tabs -------------------------------------------------------------------

function renderTeamSettings() {
    return [
        card('基本資料', `
            <div class="settings-grid">
                ${field('球隊名稱', textInput('team.name', { placeholder: '例如：台大電機女排' }))}
                ${field('簡稱', textInput('team.short_name', { placeholder: '顯示在手機版標題' }))}
                ${field('運動', textInput('team.sport', { placeholder: '排球' }))}
                ${field('主題色', `<input type="color" data-path="team.accent_color" value="${escapeHtml(settingsValue('team.accent_color') || '#e8590c')}">`)}
            </div>
            ${field('頁尾版權文字', textInput('team.copyright', { placeholder: '© 2026 ...' }))}
        `, '這些資料會顯示在網站標題、頁尾與 FB 貼文中。'),
        card('聯絡人', `
            <div class="contact-rows" role="table" aria-label="聯絡人">
                <div class="contact-rows__head" role="row"><span></span><span role="columnheader">顯示名稱</span><span role="columnheader">連結</span></div>
                ${contactRow('隊長', 'contacts.captain_name', 'contacts.captain_link', '名字', 'https://www.facebook.com/...')}
                ${contactRow('副隊長', 'contacts.vice_name', 'contacts.vice_link', '名字', 'https://www.facebook.com/...')}
                ${contactRow('Instagram', 'contacts.ig_text', 'contacts.ig_link', '帳號名稱', 'https://www.instagram.com/...')}
                ${contactRow('FB 社團', 'contacts.fb_group_name', 'contacts.fb_group_url', '社團名稱', 'https://www.facebook.com/groups/...')}
            </div>
        `, '顯示在網站頁尾；有填連結的會變成可以點的連結。'),
    ].join('');
}

function renderVenueSettings() {
    const venue = settingsState.config.venue;
    const lottery = settingsState.config.lottery;
    const venueRows = venue.venues.map((item, index) => `
        <tr>
            <td><input type="text" value="${escapeHtml(item.sn)}" onchange="updateVenueRow(${index}, 'sn', this.value)" inputmode="numeric" aria-label="場地代碼"></td>
            <td><input type="text" value="${escapeHtml(item.name)}" onchange="updateVenueRow(${index}, 'name', this.value)" aria-label="場地名稱"></td>
            <td class="center"><input type="checkbox" ${venue.lottery_courts.includes(item.name) ? 'checked' : ''} onchange="toggleLotteryCourt('${escapeHtml(item.name)}', this.checked)" aria-label="${escapeHtml(item.name)} 可以投籤"></td>
            <td><button type="button" class="icon-btn icon-btn--plain" title="刪除" aria-label="刪除" onclick="removeVenueRow(${index})"><i class="fas fa-times"></i></button></td>
        </tr>
    `).join('');
    const slotRows = venue.slots.map((slot, index) => `
        <tr>
            <td>${['前半', '後半'][index] || `第 ${index + 1} 段`}</td>
            <td><input type="number" aria-label="開始幾點" min="0" max="23" value="${slot.start_hour}" onchange="updateSlotRow(${index}, 'start_hour', this.value)"></td>
            <td><input type="number" aria-label="結束幾點" min="1" max="24" value="${slot.end_hour}" onchange="updateSlotRow(${index}, 'end_hour', this.value)"></td>
            <td><button type="button" class="icon-btn icon-btn--plain" title="刪除" aria-label="刪除" onclick="removeSlotRow(${index})"><i class="fas fa-times"></i></button></td>
        </tr>
    `).join('');
    const weekdays = WEEKDAY_LABELS.map((label, index) => `
        <label class="chip-check"><input type="checkbox" ${lottery.practice_weekdays.includes(index) ? 'checked' : ''} onchange="togglePracticeWeekday(${index}, this.checked)"><span>週${label}</span></label>
    `).join('');
    return [
        card('台大場地系統', `
            <div class="settings-grid">
                ${field('場地類別代碼 (K)', textInput('venue.category_k'), '排球場是 89，可在場地租借網址 ?K= 後面找到。')}
                <div class="settings-field settings-field--action">
                    <span class="settings-field__label">&nbsp;</span>
                    <button type="button" class="court-btn" onclick="discoverVenues(this)">從場地系統讀取場地清單</button>
                </div>
            </div>
            <table class="settings-table"><thead><tr><th>場地代碼 (SN)</th><th>名稱</th><th>投籤場地</th><th></th></tr></thead><tbody>${venueRows}</tbody></table>
            <button type="button" class="link-btn" onclick="addVenueRow()">＋ 新增場地</button>
        `, '勾選「投籤場地」的場地才會出現在投籤表與機率分析中。'),
        card('練球時段', `
            <table class="settings-table"><thead><tr><th>時段</th><th>開始（時）</th><th>結束（時）</th><th></th></tr></thead><tbody>${slotRows}</tbody></table>
            <button type="button" class="link-btn" onclick="addSlotRow()">＋ 新增時段</button>
            <div class="settings-field"><span class="settings-field__label">練球星期</span><div class="chip-row">${weekdays}</div>
            <small class="settings-field__hint">這是每週固定的練球日：首頁「練球日曆」還沒排的月份會照這個；要逐日調整（不練、改時間）請到練球日曆。機率模型也用這個算「本學期」與「長期」。</small></div>
        `),
        card('投籤規則', `
            <div class="settings-grid">
                ${field('每個帳號可投籤數', numberInput('lottery.tickets_per_account', 1, 50))}
                ${field('同一場地時段最多投幾張', numberInput('lottery.max_tickets_per_pool', 1, 10))}
                ${field('晚場權重（相對早場）', numberInput('lottery.late_slot_weight', 0.1, 5, 0.1), '策略會優先把籤投在權重高的時段。')}
                ${field('長期統計半衰期（月）', numberInput('lottery.half_life_months', 1, 60), '越小越重視最近的月份。')}
            </div>
            <p class="settings-note">帳號數量在「台大場租帳號」分頁設定；目前總共 <strong>${lottery.accounts.length * lottery.tickets_per_account}</strong> 張籤。</p>
        `),
        card('中籤判斷', `
            ${field('我們帳號在場地表上顯示的名稱（逗號分隔）', `<textarea data-path="venue.team_keywords" data-type="list" rows="2">${escapeHtml(venue.team_keywords.join(', '))}</textarea>`, '從場地系統拉結果時，「借用單位」含有這些字就算我們中籤。')}
            ${field('排除關鍵字（逗號分隔）', `<textarea data-path="venue.exclude_keywords" data-type="list" rows="2">${escapeHtml(venue.exclude_keywords.join(', '))}</textarea>`)}
            ${toggleInput('venue.ignore_reservation', '忽略「預約」中的場地（只算抽籤結果）')}
        `),
    ].join('');
}

function updateVenueRow(index, key, value) {
    const venues = settingsState.config.venue.venues;
    const oldName = venues[index].name;
    venues[index][key] = String(value).trim();
    if (key === 'name') {
        settingsState.config.venue.lottery_courts = settingsState.config.venue.lottery_courts.map((name) => (name === oldName ? venues[index].name : name));
    }
    markSettingsDirty();
}

function toggleLotteryCourt(name, checked) {
    const courts = new Set(settingsState.config.venue.lottery_courts);
    if (checked) courts.add(name); else courts.delete(name);
    const order = settingsState.config.venue.venues.map((v) => v.name);
    settingsState.config.venue.lottery_courts = order.filter((item) => courts.has(item));
    markSettingsDirty();
}

function addVenueRow() {
    settingsState.config.venue.venues.push({ sn: '', name: `Court ${settingsState.config.venue.venues.length + 1}` });
    markSettingsDirty();
    renderSettingsPage();
}

function removeVenueRow(index) {
    const [removed] = settingsState.config.venue.venues.splice(index, 1);
    settingsState.config.venue.lottery_courts = settingsState.config.venue.lottery_courts.filter((name) => name !== removed?.name);
    markSettingsDirty();
    renderSettingsPage();
}

function updateSlotRow(index, key, value) {
    settingsState.config.venue.slots[index][key] = Number.parseInt(value, 10) || 0;
    markSettingsDirty();
}

function addSlotRow() {
    const slots = settingsState.config.venue.slots;
    const last = slots[slots.length - 1];
    const start = last ? Math.min(last.end_hour, 22) : 18;
    slots.push({ key: `slot${slots.length + 1}`, label: '', start_hour: start, end_hour: Math.min(start + 2, 24) });
    markSettingsDirty();
    renderSettingsPage();
}

function removeSlotRow(index) {
    if (settingsState.config.venue.slots.length <= 1) return showToast('至少要有一個時段', 'error');
    settingsState.config.venue.slots.splice(index, 1);
    markSettingsDirty();
    renderSettingsPage();
}

function togglePracticeWeekday(index, checked) {
    const days = new Set(settingsState.config.lottery.practice_weekdays);
    if (checked) days.add(index); else days.delete(index);
    settingsState.config.lottery.practice_weekdays = [...days].sort((a, b) => a - b);
    markSettingsDirty();
}

async function discoverVenues(button) {
    await withButtonLoading(button, '讀取中', async () => {
        try {
            const data = await apiJson('/api/settings/discover_venues', {
                method: 'POST',
                body: { category_k: settingsState.config.venue.category_k },
            });
            const previous = new Map(settingsState.config.venue.venues.map((v) => [v.sn, v.name]));
            settingsState.config.venue.venues = data.venues.map((v) => ({ sn: v.sn, name: previous.get(v.sn) || v.name }));
            const names = new Set(settingsState.config.venue.venues.map((v) => v.name));
            settingsState.config.venue.lottery_courts = settingsState.config.venue.lottery_courts.filter((name) => names.has(name));
            markSettingsDirty();
            renderSettingsPage();
            showToast(`找到 ${data.venues.length} 個場地：${data.venues.map((v) => v.label).join('、')}`, 'success', 5000);
        } catch (error) {
            showToast(error.message || '讀取失敗', 'error');
        }
    });
}

function renderAccountSettings() {
    const accounts = settingsState.config.lottery.accounts;
    const stored = settingsState.secrets.ntu_passwords || {};
    const rows = accounts.map((account, index) => `
        <div class="account-card">
            <div class="account-card__badge">${escapeHtml(account.label)}</div>
            <div class="settings-grid settings-grid--tight">
                <label class="settings-field"><span class="settings-field__label">代號</span>
                    <input type="text" value="${escapeHtml(account.label)}" maxlength="12" onchange="updateAccountField(${index}, 'label', this.value)"></label>
                <label class="settings-field"><span class="settings-field__label">場地表上的名稱</span>
                    <input type="text" value="${escapeHtml(account.display_name)}" placeholder="例如：電機工程學系" onchange="updateAccountField(${index}, 'display_name', this.value)"></label>
                <label class="settings-field"><span class="settings-field__label">台大場租帳號</span>
                    <input type="text" value="${escapeHtml(account.username)}" autocomplete="off" onchange="updateAccountField(${index}, 'username', this.value)"></label>
                <div class="settings-field"><span class="settings-field__label">密碼（加密保存）</span>
                    <div class="secret-row">
                        <span class="secret-pill ${stored[account.label] ? 'secret-pill--set' : ''}">${stored[account.label] ? '已設定' : '未設定'}</span>
                        <button type="button" class="link-btn" onclick="setNtuPassword('${escapeHtml(account.label)}')">${stored[account.label] ? '更換' : '設定'}</button>
                        ${stored[account.label] ? `<button type="button" class="link-btn" onclick="revealNtuPassword('${escapeHtml(account.label)}')">查看</button>
                        <button type="button" class="link-btn link-btn--danger" onclick="clearNtuPassword('${escapeHtml(account.label)}')">清除</button>` : ''}
                    </div>
                </div>
            </div>
            <button type="button" class="icon-btn icon-btn--plain" title="移除帳號" aria-label="移除帳號" onclick="removeAccount(${index})"><i class="fas fa-times"></i></button>
        </div>
    `).join('');
    return card('投籤帳號', `
        ${rows}
        <button type="button" class="link-btn" onclick="addAccount()">＋ 新增帳號</button>
        <p class="settings-note">
            密碼會加密保存，只用在「送出投籤」時提醒你用哪個帳號登入；要查看得再輸入一次你自己的網站密碼。
            「場地表上的名稱」填場地租借系統上顯示的借用單位，網站靠它認出哪些場是我們的。
        </p>
    `, `目前 ${accounts.length} 個帳號 × 每個 ${settingsState.config.lottery.tickets_per_account} 張籤。`);
}

function updateAccountField(index, key, value) {
    const account = settingsState.config.lottery.accounts[index];
    const trimmed = String(value).trim();
    if (key === 'display_name') {
        const keywords = settingsState.config.venue.team_keywords.filter((k) => k !== account.display_name);
        if (trimmed && !keywords.includes(trimmed)) keywords.push(trimmed);
        settingsState.config.venue.team_keywords = keywords;
    }
    account[key] = trimmed;
    markSettingsDirty();
}

function addAccount() {
    const accounts = settingsState.config.lottery.accounts;
    const used = new Set(accounts.map((a) => a.label));
    let code = 65;
    while (used.has(String.fromCharCode(code)) && code < 90) code++;
    accounts.push({ label: String.fromCharCode(code), display_name: '', username: '' });
    markSettingsDirty();
    renderSettingsPage();
}

async function removeAccount(index) {
    const accounts = settingsState.config.lottery.accounts;
    if (accounts.length <= 1) return showToast('至少要有一個帳號', 'error');
    if (!(await uiConfirm(`確定移除帳號 ${accounts[index].label}？`))) return;
    accounts.splice(index, 1);
    markSettingsDirty();
    renderSettingsPage();
}

async function setNtuPassword(label) {
    if (settingsState.dirty) return showToast('請先儲存設定再設定密碼', 'error');
    const password = await uiPrompt(`帳號 ${label} 的場租密碼`, { body: '會加密保存，只用來登入台大場地系統。', type: 'password', autocomplete: 'new-password' });
    if (!password) return;
    try {
        const data = await apiJson('/api/settings/ntu_password', { method: 'POST', body: { label, password } });
        settingsState.secrets = data.secrets;
        renderSettingsPage();
        showToast('已加密保存', 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function clearNtuPassword(label) {
    if (!(await uiConfirm(`清除帳號 ${label} 保存的密碼？`))) return;
    try {
        const data = await apiJson('/api/settings/ntu_password', { method: 'POST', body: { label, password: '' } });
        settingsState.secrets = data.secrets;
        renderSettingsPage();
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function revealNtuPassword(label) {
    const confirmPassword = await uiPrompt('確認是你本人', { body: '請輸入你登入這個網站的密碼。', type: 'password', autocomplete: 'current-password', ok: '確認' });
    if (!confirmPassword) return;
    try {
        const data = await apiJson('/api/settings/ntu_password/reveal', {
            method: 'POST',
            body: { label, confirm_password: confirmPassword },
        });
        if (data.password) {
            await copyTextSilently(data.password);
            showToast(`帳號 ${label} 的密碼已複製到剪貼簿`, 'success');
        } else {
            showToast('沒有保存的密碼', 'error');
        }
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function copyTextSilently(text) {
    try {
        await navigator.clipboard.writeText(text);
    } catch (error) {
        await uiPrompt('請手動複製', { value: text, ok: '完成', cancel: '' });
    }
}

function renderScheduleLine(entry) {
    if (!entry || !entry.enabled) return '<span class="muted">現在是關著的。</span>';
    return `下次執行：<strong>${escapeHtml(entry.next_run)}</strong>${entry.last_period ? `（上次：${escapeHtml(entry.last_period)}）` : ''}`;
}

// 'pull:2027-01' -> 拉場地結果（2027-01）
function runJobLabel(job) {
    const [kind, detail] = String(job || '').split(':');
    const label = { pull: '拉場地結果', auto_pull: '拉場地結果', fb_post: '發 FB', reminder: '投籤提醒', practice_post: '練球文', youtube: '同步 YouTube', youtube_sync: '同步 YouTube' }[kind] || kind;
    return detail ? `${label}（${detail}）` : label;
}

function renderAutomationSettings() {
    const schedule = settingsState.schedule || {};
    const runs = settingsState.recentRuns.map((run) => `
        <li>
            <span class="status-pill status-pill--${escapeHtml(run.status || '')}">${escapeHtml({ success: '成功', ok: '成功', error: '失敗', running: '進行中', skipped: '略過' }[run.status] || run.status || '')}</span>
            <div><strong>${escapeHtml(runJobLabel(run.job))}</strong><small>${escapeHtml(`${shortDateLabel(String(run.started_at || '').slice(0, 10))} ${String(run.started_at || '').slice(11, 16)}`)}</small><p>${escapeHtml(run.message || '')}</p></div>
        </li>`).join('');
    return [
        card('自動拉中籤結果', `
            ${toggleInput('automation.auto_pull_enabled', '每月自動從台大場地系統拉抽籤結果')}
            <div class="settings-grid settings-grid--inline">
                ${field('每月幾號', numberInput('automation.auto_pull_day', 1, 28))}
                ${field('幾點', numberInput('automation.auto_pull_hour', 0, 23))}
                ${field('幾分', numberInput('automation.auto_pull_minute', 0, 59))}
                ${field('拉哪個月', `<select data-path="automation.auto_pull_month">
                    <option value="next" ${settingsValue('automation.auto_pull_month') === 'next' ? 'selected' : ''}>下個月（公告抽籤結果）</option>
                    <option value="current" ${settingsValue('automation.auto_pull_month') === 'current' ? 'selected' : ''}>這個月</option>
                </select>`)}
            </div>
            <p class="settings-note">${renderScheduleLine(schedule.auto_pull)}　時區 ${escapeHtml(schedule.timezone || '')}</p>
            <div class="settings-actions">
                <input type="month" id="settings-pull-month" aria-label="拉哪個月" value="${escapeHtml(getMonthData(1).id)}">
                <button type="button" class="court-btn" onclick="runSettingsJob('pull', this)">立即拉取</button>
            </div>
        `, '場地表是公開資料，不需要登入任何帳號。'),
        card('投籤提醒', `
            ${toggleInput('automation.submit_reminder_enabled', '在網站頂端提醒隊長投籤')}
            <div class="settings-grid settings-grid--inline">
                ${field('每月幾號', numberInput('automation.submit_day', 1, 28))}
                ${field('幾點', numberInput('automation.submit_hour', 0, 23))}
            </div>
            <p class="settings-note">${renderScheduleLine(schedule.reminder)}</p>
        `),
        card('自動發 FB', `
            ${toggleInput('automation.fb_auto_post_enabled', '拉完結果後自動把場地單發到粉絲專頁')}
            <div class="settings-grid settings-grid--inline">
                ${field('每月幾號', numberInput('automation.fb_post_day', 1, 28))}
                ${field('幾點', numberInput('automation.fb_post_hour', 0, 23))}
            </div>
            <p class="settings-note">${renderScheduleLine(schedule.fb_post)}　需要在 Facebook 分頁設定粉專 ID 與權杖。</p>
        `),
        card('自動練球文', `
            <ul class="settings-rules">
                <li>每週六自動發<strong>下週（日到六）</strong>所有練球的練球文；學期中、寒訓、暑訓都一樣，一次只發一週。</li>
                <li>在日曆把某天改成不練，那天的練球文會自動刪掉（有人請假或留言的會保留）。</li>
                <li>練球文發了之後隊員才能請假；請假會變成練球文底下的留言。</li>
            </ul>
            <p class="settings-note">${schedule.practice_post?.next_run ? `下一篇：<strong>${escapeHtml(schedule.practice_post.next_run.slice(0, 10))}</strong> 發` : '排好的練球都已經發了練球文'}。練球文在首頁置頂，也會出現在「貼文」頁，隊長之後可以再編輯。</p>
            <div class="settings-actions">
                <input type="date" id="settings-practice-date" aria-label="哪一天的練球文" value="${escapeHtml(todayIso())}">
                <button type="button" class="court-btn" onclick="runPracticePostNow(this)">立即產生這天的練球文</button>
            </div>
        `),
        card('最近執行紀錄', runs
            ? `<ul class="run-log">${runs}</ul>`
            : '<p class="muted">還沒有執行紀錄。</p>'),
    ].join('');
}

async function runSettingsJob(job, button) {
    const monthInput = document.getElementById(job === 'pull' ? 'settings-pull-month' : 'settings-fb-month');
    const monthId = monthInput?.value || getMonthData(1).id;
    if (job === 'fb_post' && !(await uiConfirm(`把 ${monthId} 的場地單發到粉絲專頁？所有人都看得到。`, { ok: '發佈' }))) return;
    await withButtonLoading(button, '執行中', async () => {
        try {
            const data = await apiJson('/api/settings/run_job', { method: 'POST', body: { job, month_id: monthId } });
            showToast(data.message || '完成', 'success');
            setTimeout(() => loadSettingsPage(true), job === 'pull' ? 4000 : 500);
        } catch (error) {
            showToast(error.message, 'error', 6000);
        }
    });
}

async function runPracticePostNow(button) {
    const date = document.getElementById('settings-practice-date')?.value;
    await withButtonLoading(button, '產生中', async () => {
        try {
            if (settingsState.dirty) await saveSettings(null, { quiet: true });
            const post = await apiJson('/api/posts/practice_now', { method: 'POST', body: { date } });
            showToast(`已產生「${post.title}」`, 'success');
        } catch (error) {
            showToast(error.message, 'error', 6000);
        }
    });
}

// --- Google Drive / YouTube -------------------------------------------------

const googleState = { status: null, loading: false };

async function loadGoogleStatus(force = false) {
    if (googleState.loading || (googleState.status && !force)) return;
    googleState.loading = true;
    try {
        googleState.status = await apiJson('/api/google/status');
    } catch (error) {
        googleState.status = { error: error.message };
    } finally {
        googleState.loading = false;
    }
    if (settingsState.tab === 'google') renderSettingsPage();
}

function renderGoogleSettings() {
    const st = googleState.status;
    if (!st) {
        loadGoogleStatus();
        return '<p class="panel-placeholder">讀取 Google 連線狀態...</p>';
    }
    if (st.error) return `<p class="panel-placeholder panel-placeholder--error">${escapeHtml(st.error)}</p>`;
    const secrets = st.secrets || {};
    const queue = st.queue || {};
    const playlists = settingsValue('google.youtube_playlists') || [];
    const playlistRows = playlists.map((item, index) => `
        <div class="settings-row">
            <input type="text" value="${escapeHtml(item.playlist_id)}" placeholder="播放清單網址或 ID" onchange="updatePlaylistRow(${index}, 'playlist_id', this.value)">
            <input type="text" value="${escapeHtml(item.section_title)}" placeholder="放到哪個影片分類" onchange="updatePlaylistRow(${index}, 'section_title', this.value)">
            <button type="button" class="link-btn link-btn--danger" onclick="removePlaylistRow(${index})">移除</button>
        </div>`).join('');
    const errors = (queue.recent_errors || []).map((row) => `<li>${escapeHtml(row.name || '')}：${escapeHtml(row.error || '')}</li>`).join('');
    return [
        card('1. Google OAuth 用戶端', `
            <div class="settings-grid">
                ${field('Client ID', textInput('google.client_id', { placeholder: 'xxxx.apps.googleusercontent.com' }))}
                <div class="settings-field"><span class="settings-field__label">Client Secret</span>
                    <div class="secret-row">
                        <span class="secret-pill ${secrets.google_client_secret ? 'secret-pill--set' : ''}">${secrets.google_client_secret ? '已設定' : '未設定'}</span>
                        <button type="button" class="link-btn" onclick="setGoogleSecret('google_client_secret', '貼上 Google OAuth Client Secret（會加密保存）')">${secrets.google_client_secret ? '更換' : '設定'}</button>
                        ${secrets.google_client_secret ? `<button type="button" class="link-btn link-btn--danger" onclick="setGoogleSecret('google_client_secret', null)">清除</button>` : ''}
                    </div>
                </div>
            </div>
            <p class="settings-note">在 Google Cloud Console 建立「網頁應用程式」類型的 OAuth 用戶端，已授權的重新導向 URI 填：<code>${escapeHtml(st.redirect_uri || '')}</code>。並啟用 Google Drive API 與 YouTube Data API v3。</p>
        `, '詳細步驟見 DEPLOY.md 的「Google 雲端硬碟與 YouTube」。'),
        card('2. 連結 Google 帳號', st.connected ? `
            <p>已連結：<strong>${escapeHtml(st.email || '（未知帳號）')}</strong>${st.connected_at ? `　<span class="muted">${escapeHtml(st.connected_at)}</span>` : ''}</p>
            <div class="settings-actions">
                ${st.root_folder_url ? `<a class="court-btn" href="${escapeHtml(st.root_folder_url)}" target="_blank" rel="noopener">開啟雲端資料夾</a>` : `<button type="button" class="court-btn" onclick="googleDriveAction('create_folder', this)">建立雲端資料夾</button>`}
                <button type="button" class="court-btn court-btn--ghost" onclick="disconnectGoogle(this)">中斷連結</button>
            </div>
            <p class="settings-note">網站只能存取「自己建立的檔案」（drive.file 權限），看不到雲端硬碟裡其他檔案。可以把網站建立的資料夾拖進女排的共用資料夾。</p>
        ` : `
            <p class="muted">${st.configured ? '用女排的 Google 帳號登入並授權。' : '請先完成上一步並儲存設定。'}</p>
            <div class="settings-actions">
                <button type="button" class="court-btn court-btn--primary" ${st.configured ? '' : 'disabled'} onclick="connectGoogle()">連結 Google 帳號</button>
            </div>
        `),
        card('3. 照片存放位置', `
            ${field('照片存在哪裡', `<select data-path="google.photo_storage">
                <option value="server" ${settingsValue('google.photo_storage') !== 'drive' ? 'selected' : ''}>網站伺服器</option>
                <option value="drive" ${settingsValue('google.photo_storage') === 'drive' ? 'selected' : ''}>只存在 Google 雲端硬碟（伺服器不留照片）</option>
            </select>`)}
            ${settingsValue('google.photo_storage') === 'drive' && !st.connected ? '<p class="settings-note settings-note--error">還沒連結 Google 帳號：現在上傳照片會失敗。請先完成第 2 步。</p>' : ''}
            <p class="settings-note">伺服器上還有 <strong>${st.photos_on_server || 0}</strong> 張照片。${renderPhotoMigration(st.photo_migration)}</p>
            <div class="settings-actions">
                <button type="button" class="court-btn" ${st.connected && st.photo_storage === 'drive' && st.photos_on_server ? '' : 'disabled'} onclick="googleDriveAction('migrate_photos', this)">把伺服器上的照片搬到雲端硬碟</button>
            </div>
            <p class="settings-note">改成雲端硬碟後，新上傳的照片直接存到雲端硬碟，網站顯示時再從雲端讀取（只限隊員的照片仍然要登入才看得到）。搬移會在雲端確認上傳成功後才刪除伺服器上的檔案。首頁輪播的裁切圖很小，仍留在伺服器。<br>
            ⚠ 照片存在雲端時，請不要中斷 Google 連結或換帳號，否則照片會暫時無法顯示；網站縮圖資料夾也請勿刪除。</p>
        `, '伺服器空間不夠時建議用雲端硬碟。'),
        card('4. 貼文備份到 Google 雲端硬碟', `
            ${toggleInput('google.drive_enabled', '每篇貼文自動存一份 Google 文件到雲端硬碟（照片存在伺服器時，照片也會備份）')}
            ${field('雲端資料夾名稱', textInput('google.drive_folder_name', { placeholder: `${APP_CONFIG.team?.name || '球隊'} 網站資料` }), '只在第一次建立資料夾時使用')}
            <p class="settings-note">待上傳 ${queue.pending || 0}　已完成 ${queue.done || 0}　失敗 ${queue.error || 0}${st.last_drive_sync ? `　上次同步 ${escapeHtml(st.last_drive_sync)}` : ''}</p>
            ${errors ? `<ul class="settings-list settings-list--error">${errors}</ul>` : ''}
            ${st.last_error ? `<p class="settings-note settings-note--error">${escapeHtml(st.last_error)}</p>` : ''}
            <div class="settings-actions">
                <button type="button" class="court-btn" ${st.connected ? '' : 'disabled'} onclick="googleDriveAction('backfill', this)">備份所有舊照片與貼文</button>
                ${queue.error ? `<button type="button" class="court-btn court-btn--ghost" onclick="googleDriveAction('retry', this)">重試失敗項目</button>` : ''}
            </div>
        `, '自動備份：Google 暫時連不上時會排隊、之後自動重試，不會遺失。'),
        card('5. YouTube 播放清單同步', `
            ${toggleInput('google.youtube_sync_enabled', '每小時自動把播放清單的新影片加到「資料 → 影片」')}
            <div class="settings-rows">${playlistRows || '<p class="muted">還沒有播放清單。</p>'}</div>
            <div class="settings-actions">
                <button type="button" class="court-btn court-btn--ghost" onclick="addPlaylistRow()">新增播放清單</button>
                <button type="button" class="court-btn" onclick="syncYoutubeNow(this)">立即同步</button>
            </div>
            <div class="settings-field"><span class="settings-field__label">YouTube API key（選用）</span>
                <div class="secret-row">
                    <span class="secret-pill ${secrets.youtube_api_key ? 'secret-pill--set' : ''}">${secrets.youtube_api_key ? '已設定' : '未設定'}</span>
                    <button type="button" class="link-btn" onclick="setGoogleSecret('youtube_api_key', '貼上 YouTube Data API key（會加密保存）')">${secrets.youtube_api_key ? '更換' : '設定'}</button>
                    ${secrets.youtube_api_key ? `<button type="button" class="link-btn link-btn--danger" onclick="setGoogleSecret('youtube_api_key', null)">清除</button>` : ''}
                </div>
            </div>
            <p class="settings-note">流程：在 YouTube 上傳影片（公開或不公開）→ 加入播放清單 → 網站自動同步。不公開清單需要「連結 Google 帳號」用的是清單擁有者；公開清單只填 API key 也可以。${st.last_youtube_sync ? `上次同步 ${escapeHtml(st.last_youtube_sync)}` : ''}</p>
        `, '網站不直接上傳到 YouTube：未經 Google 審核的應用程式透過 API 上傳的影片會被強制設為私人，所以直接在 YouTube 上傳最穩。'),
    ].join('');
}

function renderPhotoMigration(progress) {
    if (!progress || !progress.total) return '';
    if (!progress.finished_at) return `　搬移中：${progress.done}/${progress.total}`;
    return `　上次搬移：完成 ${progress.done}/${progress.total}${progress.failed ? `，失敗 ${progress.failed}（${escapeHtml(progress.last_error || '檔案不存在')}）` : ''}`;
}

function updatePlaylistRow(index, key, value) {
    const list = settingsValue('google.youtube_playlists') || [];
    list[index][key] = value;
    setSettingsValue('google.youtube_playlists', list);
}

function addPlaylistRow() {
    const list = settingsValue('google.youtube_playlists') || [];
    list.push({ playlist_id: '', section_title: '比賽影片' });
    setSettingsValue('google.youtube_playlists', list);
    renderSettingsPage();
}

function removePlaylistRow(index) {
    const list = settingsValue('google.youtube_playlists') || [];
    list.splice(index, 1);
    setSettingsValue('google.youtube_playlists', list);
    renderSettingsPage();
}

async function setGoogleSecret(field, promptText) {
    let value = '';
    if (promptText) {
        value = await uiPrompt(promptText, { type: 'password', autocomplete: 'off' });
        if (!value) return;
    } else if (!(await uiConfirm('清除這組資料？'))) {
        return;
    }
    try {
        await apiJson('/api/google/credentials', { method: 'POST', body: { [field]: value } });
        await loadGoogleStatus(true);
        showToast('已保存', 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function connectGoogle() {
    if (settingsState.dirty) await saveSettings(null, { quiet: true });
    window.location.href = '/google/connect';
}

async function disconnectGoogle(button) {
    const warning = googleState.status?.photo_storage === 'drive'
        ? '中斷 Google 連結？照片目前存在雲端硬碟，中斷後網站上的照片會無法顯示，直到用同一個 Google 帳號重新連結。'
        : '中斷 Google 連結？已備份到雲端的檔案不會被刪除。';
    if (!(await uiConfirm(warning, { ok: '中斷連結', danger: true }))) return;
    await withButtonLoading(button, '處理中', async () => {
        await apiJson('/api/google/disconnect', { method: 'POST', body: {} });
        await loadGoogleStatus(true);
    });
}

async function googleDriveAction(action, button) {
    await withButtonLoading(button, '處理中', async () => {
        try {
            if (settingsState.dirty) await saveSettings(null, { quiet: true });
            const data = await apiJson('/api/google/drive', { method: 'POST', body: { action } });
            if (data.message) showToast(data.message, 'success');
            await loadGoogleStatus(true);
        } catch (error) {
            showToast(error.message, 'error', 6000);
        }
    });
}

async function syncYoutubeNow(button) {
    await withButtonLoading(button, '同步中', async () => {
        try {
            if (settingsState.dirty) await saveSettings(null, { quiet: true });
            const data = await apiJson('/api/google/sync_youtube', { method: 'POST', body: {} });
            showToast(data.message || '同步完成', 'success', 5000);
            await loadGoogleStatus(true);
            if (typeof loadVideoSections === 'function') loadVideoSections();
        } catch (error) {
            showToast(error.message, 'error', 7000);
        }
    });
}

function handleGoogleRedirectResult() {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('google') && !params.has('google_error')) return;
    if (params.get('google') === 'connected') showToast('Google 帳號已連結', 'success', 5000);
    if (params.get('google_error')) showToast(params.get('google_error'), 'error', 8000);
    history.replaceState(null, '', window.location.pathname);
    settingsState.tab = 'google';
    sessionStorage.setItem('vbt_settings_tab', 'google');
    sessionStorage.setItem(LAST_SECTION_KEY, 'settings');
}
handleGoogleRedirectResult();

function renderFacebookSettings() {
    const hasToken = settingsState.secrets.fb_page_token;
    return [
        card('每月場地單貼文', `
            ${field('貼文範本', `<textarea data-path="facebook.post_template" rows="5">${escapeHtml(settingsValue('facebook.post_template') || '')}</textarea>`,
                '可用變數：{month}、{year}、{schedule}（場地清單）、{team}、{site_url}')}
            ${field('網站網址（放進貼文）', textInput('facebook.site_url', { placeholder: 'https://...' }))}
            <div class="settings-actions">
                <input type="month" id="settings-fb-month" aria-label="發哪個月的場地單" value="${escapeHtml(getMonthData(1).id)}">
                <button type="button" class="court-btn" onclick="previewFacebookPost(this)">產生貼文預覽</button>
            </div>
            <div id="fb-post-preview"></div>
        `, 'Facebook 在 2024 年關閉了發文到「社團」的 API，所以社團只能用「複製貼文 → 開啟社團」貼上；粉絲專頁可以自動發。'),
        card('粉絲專頁自動發文（選用）', `
            <div class="settings-grid">
                ${field('粉絲專頁 ID', textInput('facebook.page_id', { placeholder: '1234567890' }))}
                <div class="settings-field"><span class="settings-field__label">Page Access Token</span>
                    <div class="secret-row">
                        <span class="secret-pill ${hasToken ? 'secret-pill--set' : ''}">${hasToken ? '已設定' : '未設定'}</span>
                        <button type="button" class="link-btn" onclick="setFbToken()">${hasToken ? '更換' : '設定'}</button>
                        ${hasToken ? '<button type="button" class="link-btn link-btn--danger" onclick="clearFbToken()">清除</button>' : ''}
                    </div>
                </div>
            </div>
            <p class="settings-note">在 Meta for Developers 建立 App，取得具 <code>pages_manage_posts</code> 權限的長期 Page Access Token 後貼上。權杖會加密保存。</p>
        `),
    ].join('');
}

async function previewFacebookPost(button) {
    const monthId = document.getElementById('settings-fb-month')?.value || getMonthData(1).id;
    const target = document.getElementById('fb-post-preview');
    await withButtonLoading(button, '產生中', async () => {
        try {
            if (settingsState.dirty) await saveSettings(null, { quiet: true });
            const data = await apiJson(`/api/facebook/post_preview/${encodeURIComponent(monthId)}`);
            target.innerHTML = `
                <textarea class="fb-preview" id="fb-preview-text" rows="10">${escapeHtml(data.text)}</textarea>
                <div class="settings-actions">
                    <button type="button" class="court-btn court-btn--primary" onclick="copyAndOpenGroup('${escapeHtml(data.group_url || '')}')">複製貼文${data.group_url ? '並開啟社團' : ''}</button>
                    ${data.page_configured ? `<button type="button" class="court-btn" onclick="runSettingsJob('fb_post', this)">發到粉絲專頁</button>` : ''}
                </div>
                ${data.last_post ? `<p class="settings-note">上次發文：${escapeHtml(data.last_post.posted_at || '')}</p>` : ''}
            `;
        } catch (error) {
            target.innerHTML = `<p class="panel-placeholder panel-placeholder--error">${escapeHtml(error.message)}</p>`;
        }
    });
}

async function copyAndOpenGroup(url) {
    const text = document.getElementById('fb-preview-text')?.value || '';
    await copyTextSilently(text);
    showToast('貼文已複製，到社團按「寫點什麼」貼上即可', 'success', 5000);
    if (url) window.open(url, '_blank', 'noopener');
}

async function setFbToken() {
    const token = await uiPrompt('粉絲專頁權杖', { body: '貼上 Page Access Token，會加密保存。', type: 'password' });
    if (!token) return;
    try {
        const data = await apiJson('/api/settings/fb_token', { method: 'POST', body: { token } });
        settingsState.secrets = data.secrets;
        renderSettingsPage();
        showToast('已保存', 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function clearFbToken() {
    if (!(await uiConfirm('清除粉絲專頁權杖？'))) return;
    const data = await apiJson('/api/settings/fb_token', { method: 'POST', body: { token: '' } });
    settingsState.secrets = data.secrets;
    renderSettingsPage();
}

function renderSecuritySettings() {
    return [
        card('註冊與登入', `
            ${toggleInput('security.registration_open', '開放新成員註冊（註冊後仍需隊長核准）')}
            ${field('「記住我」保持登入天數', numberInput('security.session_days', 1, 180))}
        `),
        card('網站怎麼保護資料', `
            <details class="settings-fold"><summary>看細節</summary><ul class="settings-list">
                <li>密碼用 scrypt 雜湊保存，至少 8 碼且需包含英文與數字。</li>
                <li>登入狀態存在 HttpOnly、SameSite 的簽章 Cookie，前端程式讀不到；所有修改資料的請求都要 CSRF 權杖。</li>
                <li>權限一律在伺服器端檢查，不再相信瀏覽器 localStorage 的角色。</li>
                <li>連續登入失敗會暫時鎖定（同帳號 8 次 / 同 IP 24 次，15 分鐘）。</li>
                <li>改密碼後，其他裝置的登入會自動失效。</li>
                <li>台大場租密碼、FB 權杖、Google 授權以加密金鑰加密保存，查看需要再次輸入密碼，並寫入稽核紀錄。</li>
                <li>上傳的照片會重新編碼：確認真的是圖片、移除 GPS 位置等 EXIF 資料、限制解析度。</li>
                <li>上傳與發文有頻率限制；只限隊員的貼文照片未登入看不到。</li>
                <li>網頁加上 Content-Security-Policy，只允許本站與必要的 CDN / YouTube。</li>
                <li>Google 只要求最小權限：雲端硬碟只能碰網站自己建立的檔案、YouTube 唯讀。</li>
                <li>部署在 HTTPS 後請設定 <code>VBT_COOKIE_SECURE=1</code>。</li>
            </ul></details>
        `, '密碼都加密保存、照片會清掉位置資訊，只有登入的隊員看得到隊內內容。'),
    ].join('');
}

async function saveSettings(button, { quiet = false } = {}) {
    const run = async () => {
        const before = JSON.stringify([APP_CONFIG.venue, APP_CONFIG.lottery]);
        try {
            const data = await apiJson('/api/settings', { method: 'POST', body: settingsState.config });
            applySettingsPayload(data);
            Object.assign(APP_CONFIG, await apiJson('/api/public_config'));
            if (typeof applyTeamBranding === 'function') applyTeamBranding();
            if (typeof renderFooter === 'function') renderFooter();
            renderSettingsPage();
            if (quiet) return;
            showToast('已儲存', 'success');
            // courts, slots and accounts are read once when the page opens: start again with the new ones
            if (JSON.stringify([APP_CONFIG.venue, APP_CONFIG.lottery]) !== before) setTimeout(() => location.reload(), 700);
        } catch (error) {
            if (error.payload?.tab && error.payload.tab !== settingsState.tab) switchSettingsTab(error.payload.tab); // show where it is
            showToast(error.message || '儲存失敗', 'error');
            if (button) return; // already told; the other callers stop here
            throw error;
        }
    };
    if (button) return withButtonLoading(button, '儲存中', run);
    return run();
}

window.addEventListener('beforeunload', (event) => {
    if (settingsState.dirty) {
        event.preventDefault();
        event.returnValue = '';
    }
});
