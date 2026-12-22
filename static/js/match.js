// ==========================================
// 比賽記錄：快速記分 + 球員成功／失誤統計
// ==========================================
// The match content is an append-only event log; the score, set results and
// per-player stats are all derived from it, so undo is just "drop the last event".

const MATCH_ROSTER_KEY = 'vbt_match_default_roster';
const MATCH_DRAFT_PREFIX = 'vbt_match_draft:';

// point: which side scores the rally ('us' | 'them' | null = rally continues)
const MATCH_ACTIONS = [
    { type: 'kill', label: '攻擊得分', short: '攻', point: 'us', tone: 'good', group: '攻擊' },
    { type: 'attack', label: '攻擊（未得分）', short: '攻擊', point: null, tone: 'neutral', group: '攻擊' },
    { type: 'attack_error', label: '攻擊失誤', short: '攻失', point: 'them', tone: 'bad', group: '攻擊' },
    { type: 'ace', label: '發球得分', short: 'ACE', point: 'us', tone: 'good', group: '發球' },
    { type: 'serve', label: '發球（進）', short: '發', point: null, tone: 'neutral', group: '發球' },
    { type: 'serve_error', label: '發球失誤', short: '發失', point: 'them', tone: 'bad', group: '發球' },
    { type: 'block', label: '攔網得分', short: '攔', point: 'us', tone: 'good', group: '攔網' },
    { type: 'block_touch', label: '攔網觸球', short: '觸', point: null, tone: 'neutral', group: '攔網' },
    { type: 'block_error', label: '攔網失誤', short: '攔失', point: 'them', tone: 'bad', group: '攔網' },
    { type: 'dig', label: '防守起球', short: '防', point: null, tone: 'good', group: '防守' },
    { type: 'dig_error', label: '防守失誤', short: '防失', point: 'them', tone: 'bad', group: '防守' },
    { type: 'rec3', label: '接發到位', short: '接A', point: null, tone: 'good', group: '接發', rating: 3 },
    { type: 'rec2', label: '接發普通', short: '接B', point: null, tone: 'neutral', group: '接發', rating: 2 },
    { type: 'rec1', label: '接發不到位', short: '接C', point: null, tone: 'neutral', group: '接發', rating: 1 },
    { type: 'rec_error', label: '接發失誤', short: '接失', point: 'them', tone: 'bad', group: '接發', rating: 0 },
    { type: 'assist', label: '舉球助攻', short: '助', point: null, tone: 'good', group: '舉球' },
    { type: 'set_error', label: '舉球失誤', short: '舉失', point: 'them', tone: 'bad', group: '舉球' },
    { type: 'fault', label: '犯規（觸網/持球/越線）', short: '犯規', point: 'them', tone: 'bad', group: '其他' },
];
const MATCH_TEAM_ACTIONS = [
    { type: 'opp_error', label: '對手失誤', point: 'us', tone: 'good' },
    { type: 'opp_point', label: '對手得分', point: 'them', tone: 'bad' },
];
const MATCH_ACTION_MAP = Object.fromEntries([...MATCH_ACTIONS, ...MATCH_TEAM_ACTIONS].map((a) => [a.type, a]));

const matchState = {
    list: [],
    current: null, // { id, title, opponent, match_date, status, updated_at, content }
    selectedPlayer: null,
    view: 'record', // record | stats | log
    syncTimer: null,
    syncing: false,
    unsynced: false,
};

function matchUid() {
    return Math.random().toString(36).slice(2, 10);
}

function defaultMatchContent(roster, bestOf) {
    return {
        version: 1,
        rules: { best_of: bestOf, points: 25, last_set_points: 15 },
        roster,
        events: [],
        set_index: 0,
        first_serve: 'us',
        sets: [],
    };
}

// --- derived state --------------------------------------------------------------

function matchSetTarget(content, setIndex) {
    const rules = content.rules || {};
    const decider = (rules.best_of || 3) - 1;
    return setIndex === decider ? (rules.last_set_points || 15) : (rules.points || 25);
}

function computeMatch(content) {
    const sets = [];
    const ensure = (i) => { while (sets.length <= i) sets.push({ us: 0, them: 0, winner: null, events: 0 }); return sets[i]; };
    let serving = content.first_serve || 'us';
    let lastSetSeen = 0;
    (content.events || []).forEach((event) => {
        const set = ensure(event.set);
        if (event.set !== lastSetSeen) {
            lastSetSeen = event.set;
        }
        set.events++;
        const action = MATCH_ACTION_MAP[event.type];
        if (action?.point) {
            set[action.point]++;
            serving = action.point;
        }
    });
    ensure(content.set_index || 0);
    sets.forEach((set, index) => {
        const target = matchSetTarget(content, index);
        if ((set.us >= target || set.them >= target) && Math.abs(set.us - set.them) >= 2) {
            set.winner = set.us > set.them ? 'us' : 'them';
        }
    });
    const won = sets.filter((s) => s.winner === 'us').length;
    const lost = sets.filter((s) => s.winner === 'them').length;
    const needed = Math.floor((content.rules?.best_of || 3) / 2) + 1;
    return { sets, won, lost, serving, finished: won >= needed || lost >= needed, needed };
}

function computePlayerStats(content, setFilter = null) {
    const stats = new Map();
    (content.roster || []).forEach((player) => stats.set(player.id, { player, counts: {}, points: 0, errors: 0, recCount: 0, recSum: 0 }));
    (content.events || []).forEach((event) => {
        if (setFilter !== null && event.set !== setFilter) return;
        if (!event.player || !stats.has(event.player)) return;
        const entry = stats.get(event.player);
        entry.counts[event.type] = (entry.counts[event.type] || 0) + 1;
        const action = MATCH_ACTION_MAP[event.type];
        if (action?.point === 'us') entry.points++;
        if (action?.point === 'them') entry.errors++;
        if (action?.rating !== undefined) {
            entry.recCount++;
            entry.recSum += action.rating;
        }
    });
    return [...stats.values()];
}

// --- list view ---------------------------------------------------------------------

async function initMatchTracker() {
    const root = document.getElementById('match-root');
    if (!root) return;
    if (matchState.current) return renderMatchLive();
    await loadMatchList();
}

async function loadMatchList() {
    const root = document.getElementById('match-root');
    if (!root) return;
    matchState.current = null;
    if (!matchState.list.length) root.innerHTML = '<div class="skeleton skeleton--card"></div>';
    try {
        matchState.list = await apiJson('/api/matches');
    } catch (error) {
        root.innerHTML = `<div class="empty-state"><i class="fas fa-cloud"></i><strong>比賽載入失敗</strong><p>${escapeHtml(error.message)}</p><button type="button" class="court-btn" onclick="loadMatchList()">再試一次</button></div>`;
        return;
    }
    if (matchState.current) return; // a match was opened while the list was loading
    const live = matchState.list.filter((match) => match.status === 'live');
    const list = [...live, ...matchState.list.filter((match) => match.status !== 'live')]; // the one being played comes first
    const ended = list.filter((match) => match.status !== 'live');
    const wins = ended.filter((match) => match.sets_won > match.sets_lost).length;
    const losses = ended.filter((match) => match.sets_won < match.sets_lost).length;
    root.innerHTML = `
        <div class="page-tools">
            ${ended.length ? `<div class="match-record"><strong>${wins}</strong> 勝 <strong>${losses}</strong> 敗</div>` : ''}
            <div class="page-tools__end"><button type="button" class="court-btn court-btn--primary" onclick="openNewMatchForm()"><i class="fas fa-plus"></i> 開始記分</button></div>
        </div>
        ${list.length ? `<ul class="card match-list">${list.map(renderMatchRow).join('')}</ul>` : `
        <div class="card empty-state"><i class="fas fa-trophy"></i><strong>還沒有比賽紀錄</strong><p>比賽時點球員、再點動作，比分和每個人的統計會自動算好。</p>
            <button type="button" class="court-btn" onclick="openNewMatchForm()">記第一場</button></div>`}
    `;
}

function renderMatchRow(match) {
    const live = match.status === 'live';
    const unsynced = localStorage.getItem(`${MATCH_DRAFT_PREFIX}${match.id}`) !== null;
    const setScores = (match.set_scores || []).filter(([a, b]) => a || b).map(([a, b]) => `${a}-${b}`).join('　');
    const result = live ? 'live' : (match.sets_won > match.sets_lost ? 'win' : (match.sets_won < match.sets_lost ? 'loss' : 'even'));
    const day = /^\d{4}-\d\d-\d\d$/.test(match.match_date || '') ? shortDateLabel(match.match_date) : (match.match_date || '');
    return `
        <li><button type="button" class="match-row" onclick="openMatch(${match.id})">
            <span class="match-row__mark match-row__mark--${result}">${{ live: '進行中', win: '勝', loss: '敗', even: '平' }[result]}</span>
            <span class="match-row__main"><strong>${escapeHtml(match.opponent || '未命名對手')}</strong>
                <small>${[day, match.title].filter(Boolean).map(escapeHtml).join('・')}${unsynced ? '・<em>有紀錄還沒上傳，點進來就會傳</em>' : ''}</small></span>
            <span class="match-row__score"><strong>${match.sets_won} : ${match.sets_lost}</strong><small>${escapeHtml(setScores)}</small></span>
            <i class="fas fa-chevron-right match-row__go"></i>
        </button></li>`;
}

// ---- 名單 editor: one row per player, used by the new-match and roster dialogs ----
// Rows carry the player's id, so a corrected name or number keeps the points already recorded.
const MATCH_POSITIONS = [['', '位置'], ['S', '舉球'], ['OH', '大砲'], ['MB', '攔中'], ['OP', '對角'], ['BK', '背'], ['L', '自由']];

function matchRosterRow(player = {}) {
    const known = MATCH_POSITIONS.some(([key]) => key === (player.position || ''));
    return `
        <li class="roster-row" data-id="${escapeHtml(player.id || '')}">
            <input class="roster-row__no" inputmode="numeric" maxlength="3" value="${escapeHtml(player.number || '')}" placeholder="背號" aria-label="背號">
            <input class="roster-row__name" maxlength="20" value="${escapeHtml(player.name || '')}" placeholder="名字" aria-label="名字" list="match-member-names">
            <select class="roster-row__pos" aria-label="位置">${MATCH_POSITIONS.map(([key, label]) => `<option value="${key}" ${key === (player.position || '') ? 'selected' : ''}>${label}</option>`).join('')}${known ? '' : `<option selected>${escapeHtml(player.position)}</option>`}</select>
            <button type="button" class="icon-btn icon-btn--plain" aria-label="移除" onclick="removeMatchRosterRow(this)"><i class="fas fa-times"></i></button>
        </li>`;
}

function matchTeamPlayers() {
    return teamState.members.filter((member) => member.member_type === 'active')
        .map((member) => ({ number: '', name: teamDisplayName(member.username), position: member.positions?.[0] || '' }));
}

function matchRosterField(roster) {
    return `
        <fieldset class="chip-field roster-field"><legend>名單</legend>
            <ul class="roster-rows">${roster.map(matchRosterRow).join('')}</ul>
            <div class="roster-field__tools">
                <button type="button" class="link-btn" onclick="addMatchRosterRow(this)">＋ 加一位</button>
                <button type="button" class="link-btn" onclick="addTeamToMatchRoster(this)">帶入現役隊員</button>
            </div>
            <datalist id="match-member-names">${matchTeamPlayers().map((player) => `<option value="${escapeHtml(player.name)}"></option>`).join('')}</datalist>
        </fieldset>`;
}

function markSheetEdited(el) {
    el.dispatchEvent(new Event('input', { bubbles: true }));
}

function removeMatchRosterRow(button) {
    const rows = button.closest('.roster-rows');
    button.closest('li').remove();
    markSheetEdited(rows);
}

function addMatchRosterRow(button) {
    const rows = button.closest('.roster-field').querySelector('.roster-rows');
    rows.insertAdjacentHTML('beforeend', matchRosterRow());
    rows.lastElementChild.querySelector('.roster-row__no').focus();
}

function addTeamToMatchRoster(button) {
    const rows = button.closest('.roster-field').querySelector('.roster-rows');
    const have = new Set([...rows.querySelectorAll('.roster-row__name')].map((input) => input.value.trim()));
    const missing = matchTeamPlayers().filter((player) => !have.has(player.name));
    if (!missing.length) return showToast('現役隊員都在名單上了', 'info');
    rows.insertAdjacentHTML('beforeend', missing.map(matchRosterRow).join(''));
    markSheetEdited(rows);
}

function readMatchRoster(form) {
    return [...form.querySelectorAll('.roster-row')].map((row) => {
        const number = row.querySelector('.roster-row__no').value.trim();
        const name = row.querySelector('.roster-row__name').value.trim();
        return { id: row.dataset.id || matchUid(), number, name: name || (number ? `#${number}` : ''), position: row.querySelector('.roster-row__pos').value };
    }).filter((player) => player.name).slice(0, 30);
}

function matchChoice(label, name, options, value) {
    return `<fieldset class="chip-field"><legend>${label}</legend><div class="chip-row">${options.map(([key, text]) => `
        <label class="chip"><input type="radio" name="${name}" value="${key}" ${key === value ? 'checked' : ''}><span>${text}</span></label>`).join('')}</div></fieldset>`;
}

function matchInfoFields(match = {}) {
    return `
        <label class="sheet-field"><span>對手</span><input name="opponent" maxlength="80" value="${escapeHtml(match.opponent || '')}" placeholder="例如：資工女排" autofocus></label>
        <div class="sheet-pair">
            <label class="sheet-field"><span>比賽名稱（可以不填）</span><input name="title" maxlength="80" value="${escapeHtml(match.title || '')}" placeholder="例如：大電盃 預賽"></label>
            <label class="sheet-field"><span>日期</span><input name="match_date" type="date" value="${escapeHtml(match.match_date || getBaseAppDateString())}"></label>
        </div>`;
}

function openNewMatchForm() {
    const saved = JSON.parse(localStorage.getItem(MATCH_ROSTER_KEY) || '[]');
    uiSheet({
        title: '新比賽',
        ok: '開始記分',
        html: `
            ${matchInfoFields()}
            ${matchChoice('賽制', 'best_of', [['3', '三戰兩勝'], ['5', '五戰三勝'], ['1', '一局']], '3')}
            ${matchChoice('先發球', 'first_serve', [['us', '我們'], ['them', '對手']], 'us')}
            ${matchRosterField(saved.length ? saved.map((player) => ({ ...player, id: '' })) : matchTeamPlayers())}`,
        onSubmit: createMatch,
    });
}

function getBaseAppDateString() {
    const date = typeof getBaseAppDate === 'function' ? getBaseAppDate() : new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

async function createMatch(form) {
    const roster = readMatchRoster(form);
    if (!form.opponent.value.trim()) throw new Error('先填對手是誰。');
    if (!roster.length) throw new Error('名單至少要有一位球員。');
    localStorage.setItem(MATCH_ROSTER_KEY, JSON.stringify(roster));
    const content = defaultMatchContent(roster, Number(form.best_of.value) || 3);
    content.first_serve = form.first_serve.value === 'them' ? 'them' : 'us';
    const match = await apiJson('/api/matches', {
        method: 'POST',
        body: { opponent: form.opponent.value.trim(), title: form.title.value.trim(), match_date: form.match_date.value, status: 'live', content },
    });
    showMatch(match);
}

function showMatch(match) {
    matchState.current = match;
    matchState.selectedPlayer = null;
    matchState.statsSet = null;
    matchState.view = match.status === 'live' ? 'record' : 'stats';
    renderMatchLive();
    document.querySelector('.content-wrapper')?.scrollTo({ top: 0 });
}

async function openMatch(id) {
    try {
        matchState.unsynced = false;
        const match = await apiJson(`/api/matches/${id}`);
        const draft = JSON.parse(localStorage.getItem(`${MATCH_DRAFT_PREFIX}${id}`) || 'null');
        if (draft && draft.base_updated_at === match.updated_at) {
            match.content = draft.content;
            match.status = draft.status || match.status;
            matchState.unsynced = true;
        } else if (draft) {
            const keepLocal = (await uiConfirm('要用哪一份紀錄？這台裝置有還沒同步的紀錄，但另一台裝置也更新了這場比賽。沒選的那一份會被換掉。', { ok: '用這台的', cancel: '用另一台的' }));
            if (keepLocal) {
                match.content = draft.content;
                matchState.unsynced = true;
                matchState.forceNext = true;
            } else {
                localStorage.removeItem(`${MATCH_DRAFT_PREFIX}${id}`);
            }
        }
        match.content = { ...defaultMatchContent([], 3), ...(match.content || {}) };
        showMatch(match);
        if (matchState.unsynced) scheduleMatchSync();
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function deleteCurrentMatch() {
    const match = matchState.current;
    if (!match || !(await uiConfirm(`刪除 vs ${match.opponent} 這場比賽？所有得分紀錄都會不見。`))) return;
    clearTimeout(matchState.syncTimer); // nothing left to save
    try {
        await apiJson(`/api/matches/${match.id}`, { method: 'DELETE' });
        localStorage.removeItem(`${MATCH_DRAFT_PREFIX}${match.id}`);
        matchState.unsynced = false;
        showToast(`已刪除 vs ${match.opponent}`, 'success');
        await loadMatchList();
    } catch (error) {
        if (matchState.unsynced) scheduleMatchSync();
        showToast(error.message, 'error');
    }
}

// --- live view -----------------------------------------------------------------------

function renderMatchLive() {
    const root = document.getElementById('match-root');
    const match = matchState.current;
    if (!root || !match) return;
    const content = match.content;
    const summary = computeMatch(content);
    const setIndex = content.set_index || 0;
    const current = summary.sets[setIndex] || { us: 0, them: 0 };
    const ended = match.status !== 'live';
    const setChips = summary.sets.map((set, index) => `
        <button type="button" class="set-chip${index === setIndex ? ' active' : ''} ${set.winner ? `set-chip--${set.winner}` : ''}" aria-pressed="${index === setIndex}" onclick="switchMatchSet(${index})">
            第 ${index + 1} 局 <strong>${set.us}-${set.them}</strong>
        </button>`).join('');
    const canAddSet = !ended && !summary.finished && summary.sets[summary.sets.length - 1]?.winner;
    const tabs = [...(ended ? [] : [['record', '記分']]), ['stats', '統計'], ['log', '每一球']];
    if (!tabs.some(([key]) => key === matchState.view)) matchState.view = tabs[0][0];
    const views = tabs.map(([key, label]) => `
        <button type="button" class="pc-seg__btn${matchState.view === key ? ' is-active' : ''}" aria-pressed="${matchState.view === key}" onclick="switchMatchView('${key}')">${label}</button>`).join('');
    const day = /^\d{4}-\d\d-\d\d$/.test(match.match_date || '') ? shortDateLabel(match.match_date) : '';
    const serve = (side) => (!ended && summary.serving === side ? '<i class="scoreboard__serve" title="發球" aria-label="發球"></i>' : '');

    root.innerHTML = `
        <div class="match-live">
            <div class="match-live__top">
                <button type="button" class="link-btn" onclick="leaveMatch()"><i class="fas fa-chevron-left"></i> 所有比賽</button>
                <span class="match-live__info">${[match.title, day].filter(Boolean).map(escapeHtml).join('・')}</span>
                <span class="match-sync ${matchState.unsynced ? 'is-pending' : ''}" id="match-sync-indicator">${matchState.unsynced ? '儲存中…' : '已儲存'}</span>
                <details class="ui-pop">
                    <summary class="court-btn court-btn--icon" aria-label="更多" title="更多"><i class="fas fa-ellipsis-h"></i></summary>
                    <div class="ui-pop__panel ui-pop__panel--menu" onclick="this.closest('details').open = false">
                        <button type="button" onclick="editMatchInfo()"><i class="fas fa-pen"></i><span>編輯比賽資料</span></button>
                        <button type="button" onclick="editMatchRoster()"><i class="fas fa-users"></i><span>編輯名單</span></button>
                        <button type="button" onclick="exportMatchCsv()"><i class="fas fa-download"></i><span>匯出 CSV</span></button>
                        ${ended ? '<button type="button" onclick="setMatchStatus(\'live\')"><i class="fas fa-undo"></i><span>繼續記分</span></button>' : '<button type="button" onclick="setMatchStatus(\'finished\')"><i class="fas fa-flag-checkered"></i><span>結束比賽</span></button>'}
                        ${isCaptainRole() || match.created_by === getCurrentUsername() ? '<button type="button" class="is-danger" onclick="deleteCurrentMatch()"><i class="far fa-trash-alt"></i><span>刪除比賽</span></button>' : ''}
                    </div>
                </details>
            </div>
            <div class="scoreboard${ended ? ' is-ended' : ''}">
                <div class="scoreboard__team scoreboard__team--us">
                    <span class="scoreboard__name">${escapeHtml(APP_CONFIG.team?.short_name || '我們')}${serve('us')}</span>
                    <span class="scoreboard__points">${ended ? summary.won : current.us}</span>
                </div>
                <div class="scoreboard__mid">
                    ${ended ? '<span>比賽結束</span>' : `<span>第 ${setIndex + 1} 局</span><strong>${summary.won} : ${summary.lost}</strong><small>先到 ${matchSetTarget(content, setIndex)} 分</small>`}
                </div>
                <div class="scoreboard__team scoreboard__team--them">
                    <span class="scoreboard__name">${escapeHtml(match.opponent || '對手')}${serve('them')}</span>
                    <span class="scoreboard__points">${ended ? summary.lost : current.them}</span>
                </div>
            </div>
            <div class="match-bar">
                <div class="pc-seg">${views}</div>
                ${ended || (summary.sets.length < 2 && !canAddSet) ? '' : `<div class="set-chips">${setChips}${canAddSet ? '<button type="button" class="court-btn court-btn--primary" onclick="startNextSet()">開始下一局</button>' : ''}</div>`}
            </div>
            ${summary.finished && !ended ? `<div class="match-banner"><span>${summary.won > summary.lost ? '贏了！' : '比賽打完了，'}${summary.won} : ${summary.lost}</span><button type="button" class="court-btn court-btn--primary" onclick="setMatchStatus('finished')">結束比賽</button></div>` : ''}
            <div id="match-view">${renderMatchView(summary)}</div>
        </div>
    `;
}

function renderMatchView(summary) {
    if (matchState.view === 'stats') return renderMatchStats();
    if (matchState.view === 'log') return renderMatchLog();
    return renderMatchRecorder(summary);
}

// Inside its group the button doesn't repeat the group's name: 攻擊 → 得分 / 沒得分 / 失誤
function matchActionLabel(action) {
    return { attack: '沒得分', serve: '發進', block_touch: '碰到球', dig: '起球', assist: '助攻', fault: '犯規' }[action.type] || action.label.replace(action.group, '');
}

function renderMatchRecorder(summary) {
    const content = matchState.current.content;
    const players = (content.roster || []).filter((player) => !player.hidden).map((player) => `
        <button type="button" class="player-btn${matchState.selectedPlayer === player.id ? ' active' : ''}" aria-pressed="${matchState.selectedPlayer === player.id}" onclick="selectMatchPlayer('${player.id}')">
            ${player.number ? `<span class="player-btn__number">${escapeHtml(player.number)}</span>` : ''}
            <span class="player-btn__name${player.number ? '' : ' player-btn__name--only'}">${escapeHtml(player.name)}</span>
        </button>
    `).join('');
    const selected = (content.roster || []).find((p) => p.id === matchState.selectedPlayer);
    const groups = [...new Set(MATCH_ACTIONS.map((a) => a.group))];
    const actionPad = groups.map((group) => `
        <div class="action-group">
            <span class="action-group__label">${group}</span>
            <div class="action-group__buttons">
                ${MATCH_ACTIONS.filter((a) => a.group === group).map((a) => `
                    <button type="button" class="action-btn action-btn--${a.tone}" ${selected ? '' : 'disabled'} onclick="recordMatchEvent('${a.type}')">${matchActionLabel(a)}</button>
                `).join('')}
            </div>
        </div>
    `).join('');
    const locked = summary.sets[content.set_index || 0]?.winner;
    return `
        ${locked && !summary.finished ? '<p class="match-hint">這一局打完了。按「開始下一局」繼續，記錯了就按「復原」。</p>' : ''}
        <div class="team-actions">
            ${MATCH_TEAM_ACTIONS.map((a) => `<button type="button" class="action-btn action-btn--${a.tone} action-btn--big" onclick="recordMatchEvent('${a.type}')">${a.label}</button>`).join('')}
            <button type="button" class="action-btn action-btn--ghost action-btn--big" onclick="undoMatchEvent()" ${(content.events || []).length ? '' : 'disabled'}><i class="fas fa-undo"></i> 復原</button>
        </div>
        <div class="player-grid">${players}<button type="button" class="player-btn player-btn--edit" onclick="editMatchRoster()"><i class="fas fa-pen"></i><span class="player-btn__name">名單</span></button></div>
        <p class="match-hint match-hint--step">${selected ? `<strong>${selected.number ? `${escapeHtml(selected.number)} 號 ` : ''}${escapeHtml(selected.name)}</strong> 做了什麼？` : '點一位球員，再點動作，比分會自動加。'}</p>
        <div class="action-pad">${actionPad}</div>
    `;
}

function renderMatchStats() {
    const content = matchState.current.content;
    const setIndex = matchState.statsSet ?? null;
    const sets = computeMatch(content).sets;
    const filter = sets.length < 2 ? '' : `
        <div class="set-chips">
            <button type="button" class="set-chip${setIndex === null ? ' active' : ''}" onclick="setMatchStatsFilter(null)">整場</button>
            ${sets.map((set, i) => `<button type="button" class="set-chip${setIndex === i ? ' active' : ''}" onclick="setMatchStatsFilter(${i})">第 ${i + 1} 局 <strong>${set.us}-${set.them}</strong></button>`).join('')}
        </div>`;
    if (!(content.events || []).length) return '<div class="empty-state"><i class="fas fa-chart-bar"></i><strong>還沒有紀錄</strong><p>開始記分後，每個人的得分、攻擊和接發會出現在這裡。</p></div>';
    const rows = computePlayerStats(content, setIndex)
        .filter((entry) => !entry.player.hidden || Object.keys(entry.counts).length)
        .sort((a, b) => b.points - a.points || a.errors - b.errors);
    const best = rows[0]?.points ? rows[0].player.name : '';
    const c = (entry, type) => entry.counts[type] || 0;
    const pct = (num, den) => (den ? `${Math.round((num / den) * 100)}%` : '–');
    const totals = { points: 0, errors: 0 };
    const body = rows.map((entry) => {
        const attacks = c(entry, 'kill') + c(entry, 'attack') + c(entry, 'attack_error');
        const serves = c(entry, 'ace') + c(entry, 'serve') + c(entry, 'serve_error');
        totals.points += entry.points;
        totals.errors += entry.errors;
        const hitting = attacks ? ((c(entry, 'kill') - c(entry, 'attack_error')) / attacks).toFixed(3) : '–';
        return `
            <tr>
                <td class="sticky-col"><strong>${escapeHtml(entry.player.name)}</strong>${entry.player.number ? ` <small>${escapeHtml(entry.player.number)}</small>` : ''}</td>
                <td class="num good">${entry.points}</td>
                <td class="num bad">${entry.errors}</td>
                <td class="num">${c(entry, 'kill')}/${attacks}</td>
                <td class="num">${c(entry, 'attack_error')}</td>
                <td class="num">${hitting}</td>
                <td class="num">${c(entry, 'ace')}/${serves}</td>
                <td class="num">${c(entry, 'serve_error')}</td>
                <td class="num">${c(entry, 'block')}</td>
                <td class="num">${c(entry, 'block_touch')}</td>
                <td class="num">${c(entry, 'dig')}</td>
                <td class="num">${entry.recCount ? (entry.recSum / entry.recCount).toFixed(2) : '–'} <small>(${entry.recCount})</small></td>
                <td class="num">${pct(c(entry, 'rec3'), entry.recCount)}</td>
                <td class="num">${c(entry, 'assist')}</td>
                <td class="num">${c(entry, 'set_error') + c(entry, 'fault') + c(entry, 'dig_error') + c(entry, 'block_error') + c(entry, 'rec_error')}</td>
            </tr>
        `;
    }).join('');
    const teamEvents = (content.events || []).filter((e) => setIndex === null || e.set === setIndex);
    const oppErrors = teamEvents.filter((e) => e.type === 'opp_error').length;
    const oppPoints = teamEvents.filter((e) => e.type === 'opp_point').length;
    return `
        ${filter}
        <div class="stat-tiles">
            <div class="stat-tile"><span>自己打下的分</span><strong>${totals.points}</strong></div>
            <div class="stat-tile"><span>對手失誤送的分</span><strong>${oppErrors}</strong></div>
            <div class="stat-tile"><span>我們的失誤</span><strong>${totals.errors}</strong></div>
            <div class="stat-tile"><span>對手打下的分</span><strong>${oppPoints}</strong></div>
            ${best ? `<div class="stat-tile"><span>得分最多</span><strong class="stat-tile__name">${escapeHtml(best)}</strong></div>` : ''}
        </div>
        <div class="table-scroll">
            <table class="court-table stats-table">
                <thead>
                    <tr class="stats-groups"><th class="sticky-col" rowspan="2">球員</th><th colspan="2">合計</th><th colspan="3">攻擊</th><th colspan="2">發球</th><th colspan="2">攔網</th><th>防守</th><th colspan="2">接發</th><th>舉球</th><th>其他</th></tr>
                    <tr><th>得分</th><th>失誤</th><th>得分／次數</th><th>失誤</th><th>效率</th><th>得分／次數</th><th>失誤</th><th>得分</th><th>碰到球</th><th>起球</th><th>平均（次數）</th><th>到位率</th><th>助攻</th><th>失誤</th></tr>
                </thead>
                <tbody>${body}</tbody>
            </table>
        </div>
        <p class="match-hint">攻擊效率 =（得分 − 失誤）÷ 次數。接發平均：到位 3、普通 2、不到位 1、失誤 0。</p>
    `;
}

function renderMatchLog() {
    const content = matchState.current.content;
    const roster = new Map((content.roster || []).map((p) => [p.id, p]));
    const running = new Map();
    const rows = (content.events || []).map((event) => {
        const action = MATCH_ACTION_MAP[event.type];
        const score = running.get(event.set) || { us: 0, them: 0 };
        if (action?.point) score[action.point]++;
        running.set(event.set, { ...score });
        const player = roster.get(event.player);
        return `<li class="log-item log-item--${action?.tone || 'neutral'}"><span class="log-item__score">${(content.events || []).some((e) => e.set) ? `第 ${event.set + 1} 局 ` : ''}${score.us}-${score.them}</span><span>${player ? escapeHtml(player.name) : '—'}</span><strong>${escapeHtml(action?.label || event.type)}</strong><button type="button" class="icon-btn icon-btn--plain" title="刪除這筆" aria-label="刪除這筆" onclick="removeMatchEvent('${event.id}')"><i class="fas fa-times"></i></button></li>`;
    }).reverse().join('');
    return rows ? `<ol class="match-log">${rows}</ol>` : '<div class="empty-state"><i class="fas fa-list"></i><strong>還沒有紀錄</strong><p>記錯的那一球可以在這裡刪掉。</p></div>';
}

// --- interactions -----------------------------------------------------------------

function selectMatchPlayer(id) {
    matchState.selectedPlayer = matchState.selectedPlayer === id ? null : id;
    renderMatchLive();
}

function switchMatchView(view) {
    matchState.view = view;
    renderMatchLive();
}

function setMatchStatsFilter(index) {
    matchState.statsSet = index;
    renderMatchLive();
}

function switchMatchSet(index) {
    matchState.current.content.set_index = index;
    persistMatch();
    renderMatchLive();
}

function recordMatchEvent(type) {
    const content = matchState.current.content;
    const action = MATCH_ACTION_MAP[type];
    if (!action) return;
    const isTeam = MATCH_TEAM_ACTIONS.some((a) => a.type === type);
    if (!isTeam && !matchState.selectedPlayer) return showToast('先點一位球員', 'error');
    const setIndex = content.set_index || 0;
    const summary = computeMatch(content);
    if (summary.sets[setIndex]?.winner && action.point) {
        return showToast(summary.finished ? '比賽已經打完了' : '這一局打完了，先按「開始下一局」', 'error');
    }
    content.events.push({
        id: matchUid(),
        set: setIndex,
        type,
        player: isTeam ? null : matchState.selectedPlayer,
        ts: Date.now(),
    });
    if (navigator.vibrate) navigator.vibrate(action.point ? 25 : 10);
    // keep the player selected for rally actions, release after a point
    if (action.point) matchState.selectedPlayer = null;
    const after = computeMatch(content).sets[setIndex];
    if (after?.winner && !summary.sets[setIndex]?.winner) {
        showToast(`第 ${setIndex + 1} 局結束 ${after.us}-${after.them}（${after.winner === 'us' ? '我方' : '對方'}拿下）`, 'success', 4000);
    }
    persistMatch();
    renderMatchLive();
}

function undoMatchEvent() {
    const content = matchState.current.content;
    const last = content.events.pop();
    if (!last) return;
    content.set_index = last.set;
    document.getElementById('toast-host')?.replaceChildren(); // 「第 1 局結束」 may no longer be true
    showToast(`已復原：${MATCH_ACTION_MAP[last.type]?.label || last.type}`, 'info', 1800);
    persistMatch();
    renderMatchLive();
}

function removeMatchEvent(id) {
    const content = matchState.current.content;
    const index = content.events.findIndex((event) => event.id === id);
    if (index < 0) return;
    const [removed] = content.events.splice(index, 1);
    persistMatch();
    renderMatchLive();
    showToast(`已刪除：${MATCH_ACTION_MAP[removed.type]?.label || removed.type}，比分已重算`, 'info');
}

function startNextSet() {
    const content = matchState.current.content;
    const summary = computeMatch(content);
    content.set_index = summary.sets.length;
    persistMatch();
    renderMatchLive();
}

function setMatchStatus(status) {
    matchState.current.status = status;
    matchState.view = status === 'live' ? 'record' : 'stats';
    persistMatch();
    renderMatchLive();
    if (status !== 'live') showToast('比賽已結束，統計在下面', 'success');
}

function editMatchInfo() {
    const match = matchState.current;
    uiSheet({
        title: '比賽資料',
        html: `${matchInfoFields(match)}
            ${matchChoice('賽制', 'best_of', [['3', '三戰兩勝'], ['5', '五戰三勝'], ['1', '一局']], String(match.content.rules?.best_of || 3))}
            ${matchChoice('先發球', 'first_serve', [['us', '我們'], ['them', '對手']], match.content.first_serve || 'us')}`,
        onSubmit: (form) => {
            if (!form.opponent.value.trim()) throw new Error('先填對手是誰。');
            Object.assign(match, { opponent: form.opponent.value.trim(), title: form.title.value.trim(), match_date: form.match_date.value });
            match.content.rules = { ...match.content.rules, best_of: Number(form.best_of.value) || 3 };
            match.content.first_serve = form.first_serve.value;
            persistMatch();
            renderMatchLive();
        },
    });
}

function editMatchRoster() {
    const content = matchState.current.content;
    uiSheet({
        title: '名單',
        lead: '改名字或背號，已經記的分不會跑掉。',
        html: matchRosterField((content.roster || []).filter((player) => !player.hidden)),
        onSubmit: (form) => {
            const roster = readMatchRoster(form);
            if (!roster.length) throw new Error('名單至少要有一位球員。');
            const kept = new Set(roster.map((p) => p.id));
            // keep players who already have events, even if removed from the visible list
            (content.roster || []).forEach((p) => {
                if (!kept.has(p.id) && content.events.some((e) => e.player === p.id)) roster.push({ ...p, hidden: true });
            });
            content.roster = roster;
            if (!roster.some((p) => p.id === matchState.selectedPlayer && !p.hidden)) matchState.selectedPlayer = null;
            localStorage.setItem(MATCH_ROSTER_KEY, JSON.stringify(roster.filter((p) => !p.hidden)));
            persistMatch();
            renderMatchLive();
        },
    });
}

async function leaveMatch() {
    // wait for the last points to be saved, so the list shows the right score
    const deadline = Date.now() + 2500;
    while (matchState.unsynced && Date.now() < deadline) {
        if ((await Promise.race([flushMatchSync(), new Promise((resolve) => setTimeout(resolve, 2500))])) === false) break;
        if (matchState.unsynced) await new Promise((resolve) => setTimeout(resolve, 120));
    }
    clearTimeout(matchState.syncTimer);
    matchState.current = null;
    loadMatchList();
}

function exportMatchCsv() {
    const match = matchState.current;
    const roster = new Map((match.content.roster || []).map((p) => [p.id, p]));
    const lines = [['set', 'player_number', 'player_name', 'action', 'point', 'time']];
    match.content.events.forEach((event) => {
        const player = roster.get(event.player) || {};
        const action = MATCH_ACTION_MAP[event.type] || {};
        lines.push([event.set + 1, player.number || '', player.name || '', action.label || event.type, action.point || '', new Date(event.ts).toISOString()]);
    });
    const csv = '﻿' + lines.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    link.download = `match-${match.match_date}-${match.opponent || 'opponent'}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
}

// --- persistence: local draft first, then debounced server sync ----------------------------

function persistMatch() {
    const match = matchState.current;
    if (!match) return;
    const summary = computeMatch(match.content);
    match.content.sets = summary.sets.map((s) => ({ us: s.us, them: s.them, winner: s.winner }));
    localStorage.setItem(`${MATCH_DRAFT_PREFIX}${match.id}`, JSON.stringify({
        base_updated_at: match.updated_at,
        status: match.status,
        content: match.content,
    }));
    matchState.unsynced = true;
    match.version = (match.version || 0) + 1;
    scheduleMatchSync();
}

function scheduleMatchSync() {
    clearTimeout(matchState.syncTimer);
    matchState.syncTimer = setTimeout(flushMatchSync, 1200);
}

async function flushMatchSync() {
    const match = matchState.current;
    if (!match || matchState.syncing) return;
    clearTimeout(matchState.syncTimer);
    matchState.syncing = true;
    const version = match.version;
    const indicator = document.getElementById('match-sync-indicator');
    try {
        const updated = await apiJson(`/api/matches/${match.id}`, {
            method: 'PUT',
            body: {
                title: match.title,
                opponent: match.opponent,
                match_date: match.match_date,
                status: match.status,
                content: match.content,
                base_updated_at: match.updated_at,
                force: Boolean(matchState.forceNext),
            },
        });
        matchState.forceNext = false;
        match.updated_at = updated.updated_at;
        if (match.version !== version) {
            // points were added while this was on its way: keep the draft and send again
            localStorage.setItem(`${MATCH_DRAFT_PREFIX}${match.id}`, JSON.stringify({ base_updated_at: match.updated_at, status: match.status, content: match.content }));
            if (matchState.current === match) matchState.syncTimer = setTimeout(flushMatchSync, 300);
            return;
        }
        localStorage.removeItem(`${MATCH_DRAFT_PREFIX}${match.id}`);
        if (matchState.current === match) matchState.unsynced = false;
        const label = document.getElementById('match-sync-indicator');
        if (label) { label.textContent = '已儲存'; label.classList.remove('is-pending'); }
    } catch (error) {
        if (error.status === 409) {
            const overwrite = (await uiConfirm('要用哪一份紀錄？另一台裝置也更新了這場比賽。沒選的那一份會被換掉。', { ok: '用這台的', cancel: '用另一台的' }));
            if (overwrite) {
                matchState.forceNext = true;
                matchState.syncing = false;
                return flushMatchSync();
            }
            localStorage.removeItem(`${MATCH_DRAFT_PREFIX}${match.id}`);
            matchState.current = { ...error.payload.match };
            matchState.unsynced = false;
            renderMatchLive();
        } else if (error.status === 404) {
            if (indicator) indicator.textContent = '這場比賽已經被刪除了';
            showToast('這場比賽已經被別人刪除，之後記的不會存到隊上', 'error');
            return false;
        } else if (indicator) {
            indicator.textContent = '離線，先存在這台裝置';
            indicator.classList.add('is-pending');
            matchState.syncTimer = setTimeout(flushMatchSync, 10000);
            return false;
        }
    } finally {
        matchState.syncing = false;
    }
}

window.addEventListener('online', () => { if (matchState.unsynced) flushMatchSync(); });
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && matchState.unsynced) flushMatchSync();
});
