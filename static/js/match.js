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
    root.innerHTML = '<p class="panel-placeholder">比賽列表載入中...</p>';
    try {
        matchState.list = await apiJson('/api/matches');
    } catch (error) {
        root.innerHTML = `<p class="panel-placeholder panel-placeholder--error">${escapeHtml(error.message)}</p>`;
        return;
    }
    const drafts = Object.keys(localStorage).filter((key) => key.startsWith(MATCH_DRAFT_PREFIX));
    const rows = matchState.list.map((match) => {
        const unsynced = drafts.includes(`${MATCH_DRAFT_PREFIX}${match.id}`);
        const setScores = (match.set_scores || []).filter(([a, b]) => a || b).map(([a, b]) => `${a}-${b}`).join('、');
        return `
            <li class="match-list__item">
                <button type="button" class="match-list__main" onclick="openMatch(${match.id})">
                    <span class="match-list__date">${escapeHtml(match.match_date || '')}</span>
                    <strong class="match-list__title">vs ${escapeHtml(match.opponent || '未命名對手')}</strong>
                    <span class="match-list__meta">${escapeHtml(match.title || '')}${unsynced ? ' ・ <em>尚未同步</em>' : ''}</span>
                </button>
                <span class="match-list__score ${match.sets_won > match.sets_lost ? 'is-win' : (match.sets_won < match.sets_lost ? 'is-loss' : '')}">
                    ${match.sets_won} : ${match.sets_lost}
                    <small>${escapeHtml(setScores)}</small>
                </span>
                <span class="status-pill status-pill--${match.status === 'live' ? 'running' : 'success'}">${match.status === 'live' ? '進行中' : '已結束'}</span>
            </li>
        `;
    }).join('');
    root.innerHTML = `
        <div class="match-toolbar">
            <button type="button" class="court-btn court-btn--primary" onclick="openNewMatchForm()">＋ 新比賽</button>
        </div>
        <div id="match-new-form"></div>
        ${rows ? `<ul class="match-list">${rows}</ul>` : '<div class="empty-state"><strong>還沒有比賽紀錄</strong><p>按「新比賽」開始記分。手機橫放也能用，每一球點球員、再點動作即可。</p></div>'}
    `;
}

function rosterToText(roster) {
    return (roster || []).map((p) => `${p.number || ''} ${p.name || ''}${p.position ? ` ${p.position}` : ''}`.trim()).join('\n');
}

function parseRosterText(text, previous = []) {
    const byKey = new Map(previous.map((p) => [`${p.number}|${p.name}`, p]));
    return String(text || '').split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 30).map((line) => {
        const parts = line.split(/\s+/);
        const number = /^\d{1,3}$/.test(parts[0]) ? parts.shift() : '';
        const position = parts.length > 1 && /^(OH|MB|OP|S|L|主攻|副攻|攔中|舉球|自由|L1|L2)$/i.test(parts[parts.length - 1]) ? parts.pop() : '';
        const name = parts.join(' ').slice(0, 20);
        const existing = byKey.get(`${number}|${name}`);
        return { id: existing?.id || matchUid(), number, name: name || `#${number}`, position };
    });
}

function openNewMatchForm() {
    const target = document.getElementById('match-new-form');
    if (!target) return;
    const roster = JSON.parse(localStorage.getItem(MATCH_ROSTER_KEY) || '[]');
    target.innerHTML = `
        <form class="settings-card match-form" onsubmit="createMatch(event)">
            <div class="settings-grid">
                <label class="settings-field"><span class="settings-field__label">對手</span><input name="opponent" required maxlength="80" placeholder="例如：資工女排"></label>
                <label class="settings-field"><span class="settings-field__label">比賽名稱</span><input name="title" maxlength="80" placeholder="例如：大電盃 預賽"></label>
                <label class="settings-field"><span class="settings-field__label">日期</span><input name="match_date" type="date" value="${escapeHtml(getBaseAppDateString())}"></label>
                <label class="settings-field"><span class="settings-field__label">賽制</span>
                    <select name="best_of"><option value="3">三戰兩勝（第三局 15 分）</option><option value="5">五戰三勝（第五局 15 分）</option><option value="1">一局決勝</option></select></label>
                <label class="settings-field"><span class="settings-field__label">先發球</span>
                    <select name="first_serve"><option value="us">我方</option><option value="them">對方</option></select></label>
            </div>
            <label class="settings-field"><span class="settings-field__label">名單（一行一位：背號 名字 位置）</span>
                <textarea name="roster" rows="6" placeholder="7 小明 OH&#10;12 小華 S&#10;3 小美 L">${escapeHtml(rosterToText(roster))}</textarea></label>
            <div class="settings-actions">
                <button type="button" class="court-btn court-btn--ghost" onclick="document.getElementById('match-new-form').innerHTML=''">取消</button>
                <button type="submit" class="court-btn court-btn--primary">開始記錄</button>
            </div>
        </form>
    `;
}

function getBaseAppDateString() {
    const date = typeof getBaseAppDate === 'function' ? getBaseAppDate() : new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

async function createMatch(event) {
    event.preventDefault();
    const form = event.target;
    const roster = parseRosterText(form.roster.value);
    if (roster.length === 0) return showToast('請至少輸入一位球員', 'error');
    localStorage.setItem(MATCH_ROSTER_KEY, JSON.stringify(roster));
    const content = defaultMatchContent(roster, Number(form.best_of.value) || 3);
    content.first_serve = form.first_serve.value === 'them' ? 'them' : 'us';
    try {
        const match = await apiJson('/api/matches', {
            method: 'POST',
            body: {
                opponent: form.opponent.value,
                title: form.title.value,
                match_date: form.match_date.value,
                status: 'live',
                content,
            },
        });
        matchState.current = match;
        matchState.selectedPlayer = null;
        matchState.view = 'record';
        renderMatchLive();
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function openMatch(id) {
    try {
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
        matchState.current = match;
        matchState.selectedPlayer = null;
        matchState.view = 'record';
        renderMatchLive();
        if (matchState.unsynced) scheduleMatchSync();
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function deleteCurrentMatch() {
    const match = matchState.current;
    if (!match || !(await uiConfirm(`刪除 vs ${match.opponent} 這場比賽？所有得分紀錄都會不見。`))) return;
    try {
        await apiJson(`/api/matches/${match.id}`, { method: 'DELETE' });
        localStorage.removeItem(`${MATCH_DRAFT_PREFIX}${match.id}`);
        await loadMatchList();
    } catch (error) {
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
    const setChips = summary.sets.map((set, index) => `
        <button type="button" class="set-chip${index === setIndex ? ' active' : ''} ${set.winner ? `set-chip--${set.winner}` : ''}" onclick="switchMatchSet(${index})">
            第${index + 1}局 <strong>${set.us}-${set.them}</strong>
        </button>
    `).join('');
    const canAddSet = !summary.finished && summary.sets[summary.sets.length - 1]?.winner;
    const views = [['record', '記錄'], ['stats', '統計'], ['log', '紀錄明細']].map(([key, label]) => `
        <button type="button" class="segmented__btn${matchState.view === key ? ' active' : ''}" onclick="switchMatchView('${key}')">${label}</button>
    `).join('');

    root.innerHTML = `
        <div class="match-live">
            <div class="match-live__top">
                <button type="button" class="link-btn" onclick="leaveMatch()">← 比賽列表</button>
                <span class="match-sync ${matchState.unsynced ? 'is-pending' : ''}" id="match-sync-indicator">${matchState.unsynced ? '同步中…' : '已同步'}</span>
            </div>
            <div class="scoreboard">
                <div class="scoreboard__team scoreboard__team--us ${summary.serving === 'us' ? 'is-serving' : ''}">
                    <span class="scoreboard__name">${escapeHtml(APP_CONFIG.team?.short_name || '我方')}</span>
                    <span class="scoreboard__points">${current.us}</span>
                    <span class="scoreboard__sets">局 ${summary.won}</span>
                </div>
                <div class="scoreboard__mid">
                    <span>第 ${setIndex + 1} 局</span>
                    <small>${matchSetTarget(content, setIndex)} 分制</small>
                    <small>${summary.serving === 'us' ? '◀ 我方發球' : '對方發球 ▶'}</small>
                </div>
                <div class="scoreboard__team scoreboard__team--them ${summary.serving === 'them' ? 'is-serving' : ''}">
                    <span class="scoreboard__name">${escapeHtml(match.opponent || '對手')}</span>
                    <span class="scoreboard__points">${current.them}</span>
                    <span class="scoreboard__sets">局 ${summary.lost}</span>
                </div>
            </div>
            <div class="set-chips">${setChips}${canAddSet ? '<button type="button" class="set-chip set-chip--add" onclick="startNextSet()">＋ 下一局</button>' : ''}</div>
            ${summary.finished && match.status !== 'finished' ? `<div class="match-banner">比賽結束：${summary.won} : ${summary.lost} <button type="button" class="court-btn court-btn--primary" onclick="finishMatch()">標記為已結束</button></div>` : ''}
            <div class="segmented">${views}</div>
            <div id="match-view">${renderMatchView(summary)}</div>
        </div>
    `;
}

function renderMatchView(summary) {
    if (matchState.view === 'stats') return renderMatchStats();
    if (matchState.view === 'log') return renderMatchLog();
    return renderMatchRecorder(summary);
}

function renderMatchRecorder(summary) {
    const content = matchState.current.content;
    const players = (content.roster || []).filter((player) => !player.hidden).map((player) => `
        <button type="button" class="player-btn${matchState.selectedPlayer === player.id ? ' active' : ''}" onclick="selectMatchPlayer('${player.id}')">
            <span class="player-btn__number">${escapeHtml(player.number || '–')}</span>
            <span class="player-btn__name">${escapeHtml(player.name)}</span>
        </button>
    `).join('');
    const selected = (content.roster || []).find((p) => p.id === matchState.selectedPlayer);
    const groups = [...new Set(MATCH_ACTIONS.map((a) => a.group))];
    const actionPad = groups.map((group) => `
        <div class="action-group">
            <span class="action-group__label">${group}</span>
            <div class="action-group__buttons">
                ${MATCH_ACTIONS.filter((a) => a.group === group).map((a) => `
                    <button type="button" class="action-btn action-btn--${a.tone}" ${selected ? '' : 'disabled'} onclick="recordMatchEvent('${a.type}')">${a.label}</button>
                `).join('')}
            </div>
        </div>
    `).join('');
    const locked = summary.sets[content.set_index || 0]?.winner;
    return `
        ${locked ? '<p class="match-hint">這一局已經結束，按上方「＋ 下一局」繼續，或按「復原」修正。</p>' : ''}
        <div class="team-actions">
            ${MATCH_TEAM_ACTIONS.map((a) => `<button type="button" class="action-btn action-btn--${a.tone} action-btn--big" onclick="recordMatchEvent('${a.type}')">${a.label}</button>`).join('')}
            <button type="button" class="action-btn action-btn--ghost action-btn--big" onclick="undoMatchEvent()" ${(content.events || []).length ? '' : 'disabled'}>↶ 復原</button>
        </div>
        <div class="player-grid">${players}<button type="button" class="player-btn player-btn--edit" onclick="editMatchRoster()">✎ 名單</button></div>
        <p class="match-hint">${selected ? `記錄 <strong>#${escapeHtml(selected.number)} ${escapeHtml(selected.name)}</strong> 的動作：` : '先點選球員，再點動作。得分 / 失誤會自動計入比分。'}</p>
        <div class="action-pad">${actionPad}</div>
    `;
}

function renderMatchStats() {
    const content = matchState.current.content;
    const setIndex = matchState.statsSet ?? null;
    const sets = computeMatch(content).sets;
    const filter = `
        <div class="chip-row">
            <button type="button" class="set-chip${setIndex === null ? ' active' : ''}" onclick="setMatchStatsFilter(null)">全部</button>
            ${sets.map((_, i) => `<button type="button" class="set-chip${setIndex === i ? ' active' : ''}" onclick="setMatchStatsFilter(${i})">第${i + 1}局</button>`).join('')}
        </div>
    `;
    const rows = computePlayerStats(content, setIndex);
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
                <td class="sticky-col"><strong>${escapeHtml(entry.player.number)}</strong> ${escapeHtml(entry.player.name)}</td>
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
            <div class="stat-tile"><span>我方自己得分</span><strong>${totals.points}</strong></div>
            <div class="stat-tile"><span>我方失誤送分</span><strong>${totals.errors}</strong></div>
            <div class="stat-tile"><span>對手失誤</span><strong>${oppErrors}</strong></div>
            <div class="stat-tile"><span>對手得分</span><strong>${oppPoints}</strong></div>
        </div>
        <div class="table-scroll">
            <table class="court-table stats-table">
                <thead><tr>
                    <th class="sticky-col">球員</th><th>得分</th><th>失誤</th><th>攻擊得分/次數</th><th>攻擊失誤</th><th>攻擊效率</th>
                    <th>ACE/發球</th><th>發球失誤</th><th>攔網得分</th><th>攔網觸球</th><th>防守起球</th><th>接發平均(0-3)</th><th>接發到位率</th><th>助攻</th><th>其他失誤</th>
                </tr></thead>
                <tbody>${body}</tbody>
            </table>
        </div>
        <p class="match-hint">攻擊效率 = (攻擊得分 − 攻擊失誤) ÷ 攻擊次數；接發 3 = 到位、2 = 普通、1 = 不到位、0 = 失誤。</p>
        <div class="settings-actions">
            <button type="button" class="court-btn" onclick="exportMatchCsv()">匯出 CSV</button>
            <button type="button" class="court-btn court-btn--danger" onclick="deleteCurrentMatch()">刪除這場比賽</button>
        </div>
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
        return `<li class="log-item log-item--${action?.tone || 'neutral'}"><span class="log-item__score">${event.set + 1}局 ${score.us}-${score.them}</span><span>${player ? `#${escapeHtml(player.number)} ${escapeHtml(player.name)}` : '團隊'}</span><strong>${escapeHtml(action?.label || event.type)}</strong><button type="button" class="icon-btn" title="刪除這筆" onclick="removeMatchEvent('${event.id}')">✕</button></li>`;
    }).reverse().join('');
    return rows ? `<ol class="match-log">${rows}</ol>` : '<p class="panel-placeholder">還沒有紀錄。</p>';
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
    if (!isTeam && !matchState.selectedPlayer) return showToast('請先選球員', 'error');
    const setIndex = content.set_index || 0;
    const summary = computeMatch(content);
    if (summary.sets[setIndex]?.winner && action.point) {
        return showToast('這一局已經結束，請先開始下一局', 'error');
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
    showToast(`已復原：${MATCH_ACTION_MAP[last.type]?.label || last.type}`, 'info', 1800);
    persistMatch();
    renderMatchLive();
}

function removeMatchEvent(id) {
    const content = matchState.current.content;
    content.events = content.events.filter((event) => event.id !== id);
    persistMatch();
    renderMatchLive();
}

function startNextSet() {
    const content = matchState.current.content;
    const summary = computeMatch(content);
    content.set_index = summary.sets.length;
    persistMatch();
    renderMatchLive();
}

function finishMatch() {
    matchState.current.status = 'finished';
    persistMatch();
    renderMatchLive();
}

async function editMatchRoster() {
    const content = matchState.current.content;
    const text = await uiPrompt('修改名單', { body: '一行一位：背號 名字 位置。已經有紀錄的球員，背號和名字請不要改。', multiline: true, rows: 12, value: rosterToText(content.roster) });
    if (text === null) return;
    const roster = parseRosterText(text, content.roster);
    const kept = new Set(roster.map((p) => p.id));
    // keep players who already have events, even if removed from the visible list
    (content.roster || []).forEach((p) => {
        if (!kept.has(p.id) && content.events.some((e) => e.player === p.id)) roster.push({ ...p, hidden: true });
    });
    content.roster = roster;
    localStorage.setItem(MATCH_ROSTER_KEY, JSON.stringify(roster.filter((p) => !p.hidden)));
    persistMatch();
    renderMatchLive();
}

function leaveMatch() {
    if (matchState.unsynced) flushMatchSync();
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
        localStorage.removeItem(`${MATCH_DRAFT_PREFIX}${match.id}`);
        matchState.unsynced = false;
        if (indicator) { indicator.textContent = '已同步'; indicator.classList.remove('is-pending'); }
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
        } else if (indicator) {
            indicator.textContent = '離線，稍後同步';
            indicator.classList.add('is-pending');
            matchState.syncTimer = setTimeout(flushMatchSync, 10000);
        }
    } finally {
        matchState.syncing = false;
    }
}

window.addEventListener('online', () => { if (matchState.unsynced) flushMatchSync(); });
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && matchState.unsynced) flushMatchSync();
});
