// ==========================================
// 小遊戲：排球派對 — a side-view volleyball party game.
//   對戰: 1–3 per side, the computer fills the empty spots.
//   合作挑戰: everyone on one side against a ball machine; land the ball on the "orders" that pop up
//            on the far court (扣殺 / 三傳配合 / 任意) before they run out. Two minutes, up to 3 stars.
// The game picks the touch for you (1st 接, 2nd 舉, 3rd 送過網); press 扣 in the air to spike.
// More than three touches, or the same player twice in a row (連擊), loses the point.
// Play alone, two on one keyboard, or invite teammates who are online: the host's browser runs
// the game and the server relays buttons and the picture (see vbt/blueprints/game.py).
// ==========================================

const VB = {
    W: 960, H: 540, FLOOR: 468, NET_X: 480, NET_TOP: 292, NET_HALF: 5,
    BALL_R: 15, P_R: 27, P_LEG: 16, G: 820, G_P: 2300, JUMP: 860, SPEED: 340, STEP: 1 / 120,
    CONTACT_Y: 378, SPIKE_Y: 232,
    COURT_L: 34, COURT_R: 926, // the end lines: a ball landing past them is 出界
    DIVE_SPEED: 660, DIVE_T: 0.32, DIVE_REST: 0.32, COMBO_GAP: 0.15, BOOST_T: 0.32, BOOST_H: 30, RECV_T: 0.5, PERFECT_T: [0.015, 0.13], RECV_PERFECT: [0.01, 0.22],
};
VB.GROUND_Y = VB.FLOOR - VB.P_R - VB.P_LEG;

const VB_TEAMS = [
    { name: '橘隊', color: '#f05a28', light: '#ff8a5c', dark: '#b8400f' },
    { name: '藍隊', color: '#2f6fd6', light: '#5b93ee', dark: '#1c4a9c' },
];
const VB_LEVELS = {
    // dig: chance to get a spike back; shank: chance to misjudge an easy ball; block / dive / quick / super:
    // how often the computer tries those; hit: how close the ball is when it swings (closer = better timed)
    easy: { label: '簡單', react: 0.26, noise: 22, speed: 0.8, attack: 0.45, dig: 0.3, shank: 0.12, block: 0.12, dive: 0.2, quick: 0, super: 0.4, hit: [70, 210], assist: 0.9, take: 0.85, judge: 0.5, jumpServe: 0, tip: 0 },
    normal: { label: '普通', react: 0.15, noise: 12, speed: 0.92, attack: 0.78, dig: 0.5, shank: 0.06, block: 0.35, dive: 0.45, quick: 0.2, super: 0.6, hit: [60, 150], assist: 0.8, take: 1, judge: 0.8, jumpServe: 0.3, tip: 0.05 },
    hard: { label: '困難', react: 0.1, noise: 7, speed: 1, attack: 0.88, dig: 0.45, shank: 0.04, block: 0.45, dive: 0.6, quick: 0.3, super: 0.75, hit: [56, 135], assist: 0.55, take: 1, judge: 0.9, jumpServe: 0.45, tip: 0.06 },
};
VB_LEVELS.hell = { ...VB_LEVELS.hard, label: '地獄', assist: 0.35 };
// What the computers on the other side do better than your own computer teammates (接發: digging and
// serving first). serve: jump serve speed; place: how often a serve goes for the gap between receivers;
// solo: how often it spikes when it plays alone (attack is for a team); power: how hard;
// aim: how many spots it looks at to find the open one; gain: how fast its 大招 bar fills.
const VB_FOES = {
    easy: { power: 0.88, aim: 2, solo: 0.78, block: 0.2, dig: 0.42, shank: 0.07, noise: 17, take: 0.92, dive: 0.3, jumpServe: 0.1, serve: 1, place: 0.2 },
    normal: { power: 0.76, aim: 1, solo: 0.93, dig: 0.62, shank: 0.03, noise: 9, take: 1.05, dive: 0.55, jumpServe: 0.45, serve: 1.05, place: 0.45 },
    hard: { react: 0.09, speed: 1.02, power: 0.8, aim: 2, attack: 0.9, solo: 0.98, dig: 0.62, shank: 0.02, noise: 6, take: 1.08, block: 0.48, dive: 0.68, quick: 0.35, super: 0.75, hit: [56, 132], jumpServe: 0.55, serve: 1.08, place: 0.55 },
    hell: { power: 1.12, aim: 14, gain: 1.6, react: 0.04, speed: 1.14, attack: 1, dig: 0.9, shank: 0, noise: 2, take: 1.2, block: 0.75, dive: 0.95, quick: 0.55, super: 1, hit: [50, 95], judge: 1, jumpServe: 0.9, serve: 1.22, place: 0.9, tip: 0.1 },
};
Object.keys(VB_FOES).forEach((k) => { VB_FOES[k] = { ...VB_LEVELS[k], ...VB_FOES[k] }; });

// How well the computers on ``side`` play: stronger when people are only on the other side.
function vbSkill(s, side) {
    const people = (team) => s.players.some((p) => p.side === team && p.ctrl !== 'cpu');
    return !s.coop && !people(side) && people(1 - side) ? VB_FOES[s.level] : VB_LEVELS[s.level];
}
const VB_ORDER_KINDS = {
    any: { label: '任意', icon: '🏐', base: 60, color: '#22c55e' },
    spike: { label: '扣殺', icon: '⚡', base: 100, color: '#f59e0b' },
    combo: { label: '三傳', icon: '🤝', base: 150, color: '#a855f7' },
};
// How hard each kind of ball is to get back (dig: computer's chance multiplier; take: how often a clean
// 接 still holds it — human / computer), and how hard it is to block (power).
const VB_FX = {
    '': { dig: 1, power: 1, take: [1, 1], label: '' },
    soft: { dig: 1.6, power: 0, take: [1, 1], label: '' },
    tip: { dig: 0.75, power: 0, take: [1, 0.95], label: '' },
    perfect: { dig: 0.72, power: 1, take: [0.95, 0.9], label: '完美扣殺' },
    quick: { dig: 0.6, power: 1, take: [0.92, 0.86], label: '快攻' },
    jumpserve: { dig: 0.85, power: 1, take: [0.95, 0.92], label: '跳發' },
    tornado: { dig: 0.45, power: 1, take: [0.75, 0.6], label: '龍捲扣' },
    thunder: { dig: 0.35, power: 2, take: [0.6, 0.45], label: '雷霆發球' },
    fire: { dig: 0.3, power: 2, take: [0.55, 0.45], label: '逆轉之火' },
    super: { dig: 0.2, power: 2, take: [0.5, 0.4], label: '流星扣' },
    triple: { dig: 0.2, power: 2, take: [0.5, 0.4], label: '完美三連' },
    double: { dig: 0.04, power: 3, take: [0.2, 0.1], label: '合體大招' },
};
const VB_ENERGY = { perfect: 10, quick: 14, block: 18, doubleBlock: 30, save: 8, teamwork: 10, perfectPass: 5 };
// Getting a hard ball back: energy, 精彩分 for the player, and points in 合作挑戰.
const VB_DIG_REWARD = { perfect: 12, quick: 12, jumpserve: 8, tornado: 22, thunder: 25, fire: 30, super: 30, triple: 30, double: 50 };
// 隱藏招式: locked as ??? in the lobby until someone pulls one off.
const VB_SECRETS = [
    { key: 'tip', name: '時間差', hint: '在空中把扣「連按兩下」，騙過攔網輕輕吊過去。' },
    { key: 'tornado', name: '龍捲扣', hint: '跳起來在空中「左右左」（或右左右）快速搖，再扣。要半條能量。' },
    { key: 'thunder', name: '雷霆發球', hint: '發球時先跳，在空中按扣是跳發；能量有一半以上時……' },
    { key: 'wall', name: '鐵壁', hint: '在網前跳起來時按「接」，連合體大招都擋得住。要半條能量。' },
    { key: 'fire', name: '逆轉之火', hint: '對準時機把對手的大招完美接起來。' },
    { key: 'triple', name: '完美三連', hint: '同一隊連續三下都「完美」：完美接球、完美舉球、完美扣殺。' },
    { key: 'roll', name: '滾翻起身', hint: '飛撲救球之後馬上按跳。' },
];
const VB_COOP_SECONDS = 120;
const VB_NET_MS_PLAY = 66;
const VB_NET_MS_LOBBY = 700;
const VB_TAG_COLORS = { kb1: '#f97316', kb2: '#06b6d4', net: '#22c55e', cpu: '#94a3b8' };

const vb = {
    role: null,          // null (solo / same keyboard), 'host', 'guest'
    room: null,
    lobby: null,
    s: null,             // the running game (host / solo)
    raf: 0, last: 0, acc: 0, paused: false,
    snap: null, snapAt: 0, disp: {}, lastEvent: 0,
    net: { timer: 0, inputs: {}, members: [], invited: [], declined: [], busy: false, hostName: '' },
    keys: { kb1: vbBlankKeys(), kb2: vbBlankKeys(), touch: vbBlankKeys() },
    inviteTimer: 0, inviteSeen: new Set(), shownInvite: null,
    sound: localStorage.getItem('vb_sound') !== '0',
    audio: null, bg: null, ballPath: null,
};

function vbBlankKeys() { return { l: false, r: false, j: false, h: false, b: false, u: false, jc: 0, hc: 0, bc: 0, uc: 0 }; }
function vbRand(a, b) { return a + Math.random() * (b - a); }
function vbClamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function vbSideOf(x) { return x < VB.NET_X ? 0 : 1; }
function vbDir(side) { return side === 0 ? 1 : -1; }
function vbMe() { return getCurrentUsername(); }
function vbName(user) { return typeof displayName === 'function' ? displayName(user) : user; }

// --- lobby -----------------------------------------------------------------------

function vbDefaultLobby() {
    const saved = JSON.parse(localStorage.getItem('vb_lobby') || '{}');
    return {
        mode: saved.mode === 'coop' ? 'coop' : 'versus',
        size: Array.isArray(saved.size) ? saved.size.map((n) => vbClamp(Number(n) || 1, 1, 3)) : [2, 2],
        target: [7, 11, 15].includes(saved.target) ? saved.target : 11,
        level: VB_LEVELS[saved.level] ? saved.level : 'normal',
        coopCpu: vbClamp(Number(saved.coopCpu ?? 1), 0, 2),
        local2: !!saved.local2,
        sides: {},       // player id -> side chosen by the host
        host: vbMe(),
    };
}

function vbSaveLobby() {
    const { mode, size, target, level, coopCpu, local2 } = vb.lobby;
    localStorage.setItem('vb_lobby', JSON.stringify({ mode, size, target, level, coopCpu, local2 }));
}

// Everyone who plays (people, not the computer).
function vbHumans(lobby = vb.lobby) {
    const list = [{ id: `u:${lobby.host}`, ctrl: vb.role === 'guest' ? 'net' : 'kb1', user: lobby.host }];
    if (lobby.local2) list.push({ id: 'p2', ctrl: 'kb2', user: '', name: '2P' });
    (lobby.members || vb.net.members).forEach((u) => list.push({ id: `u:${u}`, ctrl: 'net', user: u }));
    let left = 0;
    let right = 0;
    return list.map((p, i) => {
        let side = lobby.sides?.[p.id];
        if (lobby.mode === 'coop') side = 0;
        else if (side !== 0 && side !== 1) side = i === 0 ? 0 : (left <= right ? 0 : 1);
        if (side === 0) left += 1; else right += 1;
        return { ...p, side, name: p.name || vbName(p.user) };
    });
}

function vbOpen() {
    if (!vb.lobby) vb.lobby = vbDefaultLobby();
    vbBindInput();
    if (vb.s && !vb.paused && vb.role !== 'guest') vbShowStage();
    else if (vb.role === 'guest' && vb.snap && vb.room?.status === 'playing') vbShowStage();
    else vbRenderLobby();
}

function vbOnSectionChange(sectionId) {
    if (sectionId === 'game') return;
    cancelAnimationFrame(vb.demoRaf);
    if (vb.s && vb.role !== 'guest' && !vb.paused && vb.s.phase !== 'over' && !vb.room) vbPause(true);
}

// Back during a game: the first press pauses, the next one returns to the lobby (ui.js uiLayer).
function vbBackLayer() {
    const stage = document.getElementById('game-stage-wrap');
    if (!stage || stage.hidden) return null;
    if (vb.role === 'guest') return async () => { if (await uiConfirm('離開這場比賽？', { ok: '離開' })) vbLeaveRoom(); };
    if (!vb.s) return null;
    return vb.paused || vb.s.phase === 'over' ? vbBackToLobby : () => vbPause(true);
}

// Phones and tablets play with the on-screen buttons, so the help names those instead of keys.
function vbIsTouch() {
    return matchMedia('(pointer: coarse)').matches;
}

function vbTouchWords(html) {
    const words = { S: '下手', W: '上手', Space: '跳', Shift: '扣' };
    return html
        .replace('<kbd class="wide">Shift</kbd>+<kbd class="wide">Space</kbd>', '按 <kbd class="wide">大招</kbd>')
        .replace(/<kbd[^>]*>(\w+)<\/kbd>/g, (all, key) => `<kbd class="wide">${words[key] || key}</kbd>`);
}

function vbRenderLobby() {
    const box = document.getElementById('game-root');
    if (!box) return;
    document.getElementById('game-stage-wrap')?.setAttribute('hidden', '');
    const guest = vb.role === 'guest';
    const lobby = guest ? (vb.room?.lobby || {}) : vb.lobby;
    const humans = guest ? (lobby.humans || []) : vbHumans();
    const dis = guest ? 'disabled' : '';
    const pills = (name, value, options) => `<div class="vbx-pills" role="radiogroup">${options.map(([v, label]) => `
        <button type="button" role="radio" aria-checked="${String(value) === String(v)}" class="vbx-pill${String(value) === String(v) ? ' is-on' : ''}" ${dis} onclick="vbSet('${name}', '${v}')">${label}</button>`).join('')}</div>`;
    const found = new Set(vbFoundSecrets());
    const mode = lobby.mode === 'coop' ? 'coop' : 'versus';
    const solo = !guest && humans.length === 1;
    const modeCard = (key, icon, title, text) => `
        <button type="button" class="vbx-mode${mode === key ? ' is-on' : ''}" ${dis} onclick="vbSet('mode', '${key}')" aria-pressed="${mode === key}">
            <span class="vbx-mode__icon">${icon}</span>
            <span class="vbx-mode__title">${title}</span>
            <span class="vbx-mode__text">${text}</span>
        </button>`;
    const touch = vbIsTouch();
    const moves = [
        ['下手接球', '球來之前按 <kbd>S</kbd>（可以按住）', '蹲低用手臂墊球，接扣殺最穩。按得剛好是「完美接球」；打到手臂前面球往前，後面就往後。'],
        ['上手接球', '球來之前按 <kbd>W</kbd>（可以按住）', '在頭上方用手指托球，傳得最準，舉球一定要用上手；但上手接扣殺很容易被打掉。'],
        ['用頭接？！', '什麼都沒按', '球打到頭一定接不起來；打到身上偶爾能勉強救起（困難模式很少）。'],
        ['扣殺', '<kbd class="wide">Space</kbd> 跳，空中按 <kbd class="wide">Shift</kbd>', '球快碰到手才按是「完美扣殺」；太早按只會輕扣。'],
        ['跳更高', '跳起來馬上再按一次 <kbd class="wide">Space</kbd>', '比平常多跳高一點，扣球和攔網都更好打。每次起跳只能用一次。'],
        ['瞄準', '扣的時候按住方向', '往前＝打深（小心出界）、往後＝打網前、不按＝找空檔。'],
        ['飛撲', '方向 + <kbd>S</kbd>', '球還很遠時，往球的方向撲過去救球。'],
        ['攔網', '對面要扣時在網前 <kbd class="wide">Space</kbd>', '兩個人一起跳是「雙人攔網」，連大招都擋得住。有時球會打手掉到攔網的人後面，還可以接。對方發球時不能攔（攔發球犯規）。'],
        ['快攻', '舉球之前先在網前起跳', '舉球的人會直接把球送到你手上，很難防。'],
        ['跳發', '發球時先 <kbd class="wide">Space</kbd> 再 <kbd class="wide">Shift</kbd>', '比一般發球快很多。'],
        ['大招', '能量滿了在空中 <kbd class="wide">Shift</kbd>+<kbd class="wide">Space</kbd>', '流星扣！隊友在旁邊一起跳就是「合體大招」。'],
    ].map(([name, how, why]) => [name, touch ? vbTouchWords(how) : how, why]);
    box.innerHTML = `
        <div class="vbx">
            <section class="vbx-hero">
                <canvas id="vb-demo" width="960" height="540" aria-hidden="true"></canvas>
                <div class="vbx-hero__shade"></div>
                <div class="vbx-hero__content">
                    <p class="vbx-hero__kicker">台大電機女排 · 小遊戲</p>
                    <h2 class="vbx-hero__title">排球派對<span>VOLLEY PARTY</span></h2>
                    <p class="vbx-hero__lead">${guest ? `等 ${escapeHtml(vbName(vb.room?.host || ''))} 開始…` : '接、舉、扣，用招式和隊友配合，打出逆轉的大招。'}</p>
                    ${guest ? '<p class="vbx-wait"><i class="fas fa-hourglass-half"></i> 房主設定好就會開始</p>' : `
                        <button type="button" class="vbx-start" onclick="vbStart()"><i class="fas fa-play"></i> 開始${mode === 'coop' ? '合作挑戰' : '對戰'}</button>`}
                </div>
            </section>
            <div class="vbx-grid">
                <section class="vbx-panel vbx-panel--setup">
                    <h4 class="vbx-h"><span>模式</span></h4>
                    <div class="vbx-modes">
                        ${modeCard('versus', '⚔️', '對戰', '1～3 人一隊，人不夠電腦補。')}
                        ${modeCard('coop', '🤝', '合作挑戰', '大家同一邊，對面發球機；把球打進訂單區拿分。')}
                    </div>
                    ${mode === 'coop' ? `
                        <div class="vbx-row"><span>電腦隊友</span>${pills('coopCpu', lobby.coopCpu, [[0, '不要'], [1, '1 位'], [2, '2 位']])}</div>
                        <p class="vbx-note">⚡扣殺要扣進去、🤝三傳要接→舉→扣、🏐任意落進去就好。越快完成小費越多，連續成功有加倍。兩分鐘！</p>`
                    : `
                        <div class="vbx-row"><span><i class="vbx-dot" style="background:${VB_TEAMS[0].color}"></i>${VB_TEAMS[0].name}</span>${pills('size0', lobby.size?.[0], [[1, '1 人'], [2, '2 人'], [3, '3 人']])}</div>
                        <div class="vbx-row"><span><i class="vbx-dot" style="background:${VB_TEAMS[1].color}"></i>${VB_TEAMS[1].name}</span>${pills('size1', lobby.size?.[1], [[1, '1 人'], [2, '2 人'], [3, '3 人']])}</div>
                        <div class="vbx-row"><span>打到幾分</span>${pills('target', lobby.target, [[7, '7'], [11, '11'], [15, '15']])}</div>`}
                    <div class="vbx-row"><span>電腦強度</span>${pills('level', lobby.level, Object.entries(VB_LEVELS).map(([k, v]) => [k, v.label]))}</div>
                    <div class="vbx-keys">${touch ? '<div class="vbx-keys__touch">開始後會佔滿整個螢幕，按鈕在球場旁邊。手機轉橫的，球場會更大。</div>' : `
                        <div><b>1P</b><kbd>A</kbd><kbd>D</kbd> 移動 <kbd>W</kbd> 上手 <kbd>S</kbd> 下手 <kbd class="wide">Space</kbd> 跳 <kbd class="wide">左 Shift</kbd> 扣</div>
                        <div><b>2P</b><kbd>←</kbd><kbd>→</kbd> 移動 <kbd>↑</kbd> 上手 <kbd>↓</kbd> 下手 <kbd class="wide">Enter</kbd> 跳 <kbd class="wide">右 Shift</kbd> 扣</div>`}
                    </div>
                </section>
                <section class="vbx-panel">
                    <h4 class="vbx-h"><span>玩家</span><small>${solo ? '一個人玩會記到排行榜' : '多人一起玩不記排行榜'}</small></h4>
                    <ul class="vbx-players">
                        ${humans.map((p) => `
                            <li style="--team:${VB_TEAMS[p.side]?.color || '#888'}">
                                ${p.user ? userAvatar(p.user) : '<span class="member-avatar fb-avatar fb-avatar--sm vbx-p2">2P</span>'}
                                <span class="vbx-players__name">${escapeHtml(p.name)}${p.user === vbMe() ? '<small>你</small>' : ''}</span>
                                <span class="vbx-tag">${p.ctrl === 'kb2' ? '同鍵盤 2P' : (p.user === lobby.host ? '房主' : (p.ctrl === 'net' ? '線上' : '1P'))}</span>
                                ${mode === 'versus' ? `<button type="button" class="vbx-side" ${dis} onclick="vbSwapSide('${escapeHtml(p.id)}')" title="換邊">${VB_TEAMS[p.side].name}</button>` : ''}
                                ${!guest && p.ctrl === 'kb2' ? '<button type="button" class="vbx-x" onclick="vbSet(\'local2\', \'0\')" aria-label="移除 2P"><i class="fas fa-times"></i></button>' : ''}
                            </li>`).join('')}
                    </ul>
                    ${guest ? '' : `
                        ${vb.lobby.local2 || touch ? '' : '<button type="button" class="vbx-ghost" onclick="vbSet(\'local2\', \'1\')"><i class="fas fa-keyboard"></i> 加一個同鍵盤的 2P</button>'}
                        <div id="vbx-friends">${vbFriendsHtml()}</div>`}
                    ${vb.role ? `<button type="button" class="vbx-ghost vbx-ghost--danger" onclick="vbLeaveRoom()">${guest ? '離開房間' : '關閉房間'}</button>` : ''}
                    ${vb.role === 'host' ? '<p class="vbx-note">玩的時候這個分頁要開著：遊戲在你的瀏覽器上跑。</p>' : ''}
                </section>
                <section class="vbx-panel vbx-panel--wide">
                    <h4 class="vbx-h"><span>排行榜</span><small>一個人玩的最佳紀錄・每個難度前 5 名</small></h4>
                    <div class="vbx-tabs" role="tablist">
                        <button type="button" role="tab" class="${vb.boardMode !== 'versus' ? 'is-on' : ''}" onclick="vbLoadBoard('coop')">合作挑戰</button>
                        <button type="button" role="tab" class="${vb.boardMode === 'versus' ? 'is-on' : ''}" onclick="vbLoadBoard('versus')">對戰電腦</button>
                    </div>
                    <div id="vbx-board"><p class="vbx-note">載入中…</p></div>
                </section>
                <section class="vbx-panel vbx-panel--wide">
                    <h4 class="vbx-h"><span>招式表</span><small>隱藏招式 ${found.size} / ${VB_SECRETS.length}</small></h4>
                    <ul class="vbx-moves">
                        ${moves.map(([name, keys, text]) => `<li><b>${name}</b><span class="vbx-moves__keys">${keys}</span><p>${text}</p></li>`).join('')}
                    </ul>
                    <ul class="vbx-secrets">
                        ${VB_SECRETS.map((x) => found.has(x.key)
                            ? `<li class="is-found"><b>✦ ${x.name}</b><p>${x.hint}</p></li>`
                            : `<li><b>？？？</b><details><summary>看提示</summary><p>${x.hint}</p></details></li>`).join('')}
                    </ul>
                </section>
            </div>
        </div>`;
    vbLoadBoard(vb.boardMode || 'coop', true);
    vbDemoStart();
}

// The lobby's background: the computer plays itself.
function vbDemoStart() {
    cancelAnimationFrame(vb.demoRaf);
    const canvas = document.getElementById('vb-demo');
    if (!canvas) return;
    const fresh = () => {
        const players = [];
        [0, 1].forEach((side) => { for (let i = 0; i < 2; i += 1) players.push(vbPlayer({ id: `d${side}${i}`, ctrl: 'cpu', name: ['阿芳', '小隊長', '學姊', '大砲'][side * 2 + i], side }, i)); });
        return vbNewGame({ mode: 'versus', target: 99, level: 'hard', players });
    };
    if (!vb.demo) vb.demo = fresh();
    let last = performance.now();
    let acc = 0;
    let seen = vb.demo.eventId;
    const frame = (now) => {
        const el = document.getElementById('vb-demo');
        if (!el || !el.isConnected) return;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = el.clientWidth || VB.W;
        if (el.width !== Math.round(w * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round(w * dpr * VB.H / VB.W); }
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        acc += dt;
        const s = vb.demo;
        while (acc >= VB.STEP) { vbStep(s, VB.STEP); acc -= VB.STEP; }
        s.events.forEach((e) => { if (e.id > seen) { seen = e.id; vbArtEvent(e, true); } });
        s.pops = s.pops.filter((p) => s.t - p.t0 < 1.4);
        if (s.phase === 'over' || s.t > 600) { vb.demo = fresh(); seen = 0; }
        vbDraw(s, dt, el, { demo: true });
        vb.demoRaf = requestAnimationFrame(frame);
    };
    vb.demoRaf = requestAnimationFrame(frame);
}

async function vbLoadBoard(mode, quiet) {
    vb.boardMode = mode;
    document.querySelectorAll('.vbx-tabs button').forEach((b, i) => b.classList.toggle('is-on', (i === 1) === (mode === 'versus')));
    const box = document.getElementById('vbx-board');
    if (!box) return;
    if (!quiet) box.innerHTML = '<p class="vbx-note">載入中…</p>';
    try {
        const board = await apiJson(`/api/game/leaderboard?mode=${mode}`);
        vbRenderBoard(board);
    } catch (error) {
        box.innerHTML = `<p class="vbx-note">${escapeHtml(error.message)}</p>`;
    }
}

function vbRenderBoard(board) {
    const box = document.getElementById('vbx-board');
    if (!box || board.mode !== (vb.boardMode || 'coop')) return;
    const medal = (rank) => (rank <= 3 ? ['🥇', '🥈', '🥉'][rank - 1] : `<span class="vbx-rank">${rank}</span>`);
    const extra = (e) => (board.mode === 'coop'
        ? `${'★'.repeat(e.detail?.stars || 0)}${'☆'.repeat(3 - (e.detail?.stars || 0))}`
        : `${e.detail?.won ? '勝' : '敗'}・總分 ${e.score}`);
    const main = (e) => (board.mode === 'coop' ? e.score : escapeHtml(String(e.detail?.points || '－').replace('-', '：')));
    const me = vbMe();
    const column = (level) => {
        const { entries = [], me: mine = null } = board.levels?.[level] || {};
        return `
            <div class="vbx-board__col">
                <h5 class="vbx-board__level"><span class="vbx-lv vbx-lv--${level}">${VB_LEVELS[level].label}</span><small>前 5 名</small></h5>
                ${entries.length ? `<ol class="vbx-board">
                    ${entries.map((e) => `
                        <li class="${e.username === me ? 'is-me' : ''}">
                            <span class="vbx-board__rank">${medal(e.rank)}</span>
                            ${userAvatar(e.username)}
                            <span class="vbx-board__name">${escapeHtml(vbName(e.username))}<small>${extra(e)}</small></span>
                            <span class="vbx-board__score">${main(e)}</span>
                        </li>`).join('')}
                </ol>` : '<p class="vbx-empty">還沒有紀錄</p>'}
                ${mine && mine.rank > entries.length ? `<p class="vbx-note">你：第 ${mine.rank} 名・${main(mine)}</p>` : ''}
            </div>`;
    };
    box.innerHTML = `
        <div class="vbx-board__cols">${Object.keys(VB_LEVELS).map(column).join('')}</div>
        <p class="vbx-note">${board.mode === 'coop' ? '一個人玩合作挑戰的分數，選的電腦強度就是分到哪一欄。' : '對戰電腦：先比輸贏，再比贏幾分；一樣的話才比總分（比賽中的精彩分加贏球獎勵）。'}</p>`;
}

// A solo game ended: send it to the leaderboard.
async function vbSubmitScore(s) {
    const humans = s.players.filter((p) => p.ctrl !== 'cpu');
    if (humans.length !== 1 || vb.role === 'guest' || vb.net.members.length) return;
    const me = humans[0];
    let body;
    if (s.coop) {
        body = { mode: 'coop', level: s.level, score: s.coop.score, stars: s.coop.stars, orders: s.coop.done };
    } else {
        const won = s.score[me.side] > s.score[1 - me.side];
        const bonus = won ? { easy: 100, normal: 250, hard: 500, hell: 1000 }[s.level] : 0;
        body = { mode: 'versus', level: s.level, score: (me.style || 0) + bonus, won, points: `${s.score[me.side]}-${s.score[1 - me.side]}` };
    }
    try {
        const board = await apiJson('/api/game/scores', { method: 'POST', body });
        const rank = board.me?.rank;
        const best = board.me?.score === body.score && (s.coop || board.me.detail?.points === body.points);
        const result = s.coop ? `${body.score} 分` : `${body.points.replace('-', '：')}・總分 ${body.score}`;
        vb.boardNote = !rank ? '' : best ? `個人最佳！${VB_LEVELS[body.level].label}排行第 ${rank} 名（${result}）`
            : `這場 ${result}・你的最佳排第 ${rank} 名`;
        vb.boardMode = body.mode;
    } catch (error) {
        vb.boardNote = '';
    }
}

// Who can be invited. Redrawn on its own when somebody comes online, so the lobby doesn't jump.
function vbFriendsHtml() {
    const online = vbOnlineFriends();
    const invited = new Set(vb.net.invited);
    const declined = new Set(vb.net.declined);
    const members = new Set(vb.net.members);
    return `
                        <div class="vbx-sub">邀請線上的隊友 <small>${online.length ? `${online.length} 人在線上` : '目前沒有人在線上'}</small></div>
                        ${online.length ? `<ul class="vbx-online">${online.map((m) => `
                            <li>${userAvatar(m.username)}<span class="vbx-online__name">${escapeHtml(vbName(m.username))}</span>
                                ${members.has(m.username) ? '<em class="is-ok">已加入</em>'
                                    : invited.has(m.username) ? '<em>邀請中…</em>'
                                    : `<button type="button" class="vbx-mini" onclick="vbInvite('${escapeHtml(m.username)}', this)">${declined.has(m.username) ? '再邀一次' : '邀請'}</button>`}
                            </li>`).join('')}</ul>` : '<p class="vbx-note">隊友上線時會出現在這裡。</p>'}`;
}

function vbPaintFriends() {
    const box = document.getElementById('vbx-friends');
    if (!box || !box.offsetParent) return;
    const html = vbFriendsHtml();
    if (box.dataset.shown === html) return;
    box.dataset.shown = html;
    box.innerHTML = html;
}

// In the lobby, look for teammates more often than the site's usual once a minute.
setInterval(() => {
    if (document.hidden || !document.getElementById('vbx-friends')?.offsetParent) return;
    sendPresence();
}, 10000);

function vbOnlineFriends() {
    if (typeof teamState === 'undefined') return [];
    return teamState.members.filter((m) => m.username !== vbMe() && presenceOf(m.username) !== 'offline');
}

function vbSet(name, value) {
    if (vb.role === 'guest') return;
    const L = vb.lobby;
    if (name === 'mode') L.mode = value;
    if (name === 'size0') L.size[0] = Number(value);
    if (name === 'size1') L.size[1] = Number(value);
    if (name === 'target') L.target = Number(value);
    if (name === 'level') L.level = value;
    if (name === 'coopCpu') L.coopCpu = Number(value);
    if (name === 'local2') L.local2 = value === '1';
    vbSaveLobby();
    vbRenderLobby();
}

function vbSwapSide(id) {
    const p = vbHumans().find((h) => h.id === id);
    if (!p) return;
    vb.lobby.sides[id] = 1 - p.side;
    vbRenderLobby();
}

// --- game setup ------------------------------------------------------------------------

function vbStart() {
    const L = vb.lobby;
    vbSaveLobby();
    const humans = vbHumans();
    const players = [];
    const counts = [0, 0];
    humans.forEach((h) => { players.push(vbPlayer(h, counts[h.side]++)); });
    const want = L.mode === 'coop' ? [counts[0] + L.coopCpu, 0] : [Math.max(L.size[0], counts[0]), Math.max(L.size[1], counts[1])];
    [0, 1].forEach((side) => {
        for (let i = counts[side]; i < want[side]; i += 1) {
            players.push(vbPlayer({ id: `cpu${side}${i}`, ctrl: 'cpu', user: '', name: `電腦${players.filter((p) => p.ctrl === 'cpu').length + 1}`, side }, i));
        }
    });
    // Events keep counting from the last game: starting at 1 again, they'd look already played (no sound, no effects).
    vb.s = vbNewGame({ mode: L.mode, target: L.target, level: L.level, players, eventId: vb.lastEvent });
    vb.boardNote = '';
    cancelAnimationFrame(vb.demoRaf);
    vb.paused = false;
    vb.acc = 0;
    vbShowStage();
    vbSound('whistle');
    if (vb.role === 'host') vbNetSchedule();
}

function vbPlayer(h, index) {
    return {
        id: h.id, side: h.side, ctrl: h.ctrl, user: h.user || '', name: h.name || vbName(h.user), num: index + 1,
        x: 0, y: VB.GROUND_Y, vx: 0, vy: 0, onGround: true, swing: 0, swingT0: -9, cool: 0, face: vbDir(h.side),
        dive: 0, diveDir: 0, rest: 0, armed: false, boosted: false, boostDue: false, lastJT: -9, lastHT: -9, jumpT: -9, aim: 0, lastAim: 0, wig: [],
        recv: 0, recvT0: -9, tip: false, wall: false, auto: h.ctrl === 'cpu', style: 0,
        jcSeen: null, hcSeen: null, bcSeen: null, ucSeen: null, recvKind: 'under', poseKind: '', poseT: -9, passPose: '', walk: 0,
        ai: { t: 0, target: 0, mode: 'idle', key: -1, wantSpike: false, spikeT: 0, err: 0, block: false, quick: false, dive: false, hitAt: 70 },
    };
}

function vbNewGame(cfg) {
    const s = {
        mode: cfg.mode, target: cfg.target, level: cfg.level, t: 0, phase: 'serve', phaseT: 0,
        players: cfg.players, ball: { x: 0, y: 0, vx: 0, vy: 0, spin: 0 }, score: [0, 0], touches: [0, 0],
        lastTeam: -1, lastToucher: null, lastKind: '', rally: [], touchSeq: 0, servingTeam: 0, serverIdx: [0, 0],
        pops: [], popId: 0, events: [], eventId: cfg.eventId || 0, msg: null, shake: 0, winner: -1,
        energy: [0, 0], fx: '', quickFor: null, flash: 0, ballG: 1, chain: { side: -1, n: 0 }, fire: [false, false],
        found: [], serveJump: false,
        coop: cfg.mode === 'coop' ? { time: VB_COOP_SECONDS, score: 0, streak: 0, orders: [], nextOrder: 0, orderId: 0, done: 0, stars: 0 } : null,
    };
    vbPlaceForServe(s);
    if (s.coop) { vbSpawnOrder(s); vbSpawnOrder(s); }
    return s;
}

function vbTeam(s, side) { return s.players.filter((p) => p.side === side); }

function vbHome(s, p) {
    const team = vbTeam(s, p.side);
    const i = team.indexOf(p);
    const spots = { 1: [235], 2: [115, 320], 3: [100, 225, 350] }[team.length] || [235];
    return VB.NET_X - vbDir(p.side) * spots[Math.min(i, spots.length - 1)];
}

function vbServer(s) {
    if (s.coop) return null;
    const team = vbTeam(s, s.servingTeam);
    return team[s.serverIdx[s.servingTeam] % team.length];
}

function vbPlaceForServe(s) {
    s.players.forEach((p) => {
        if (!s.coop || s.t === 0) { p.x = vbHome(s, p); p.y = VB.GROUND_Y; p.vx = 0; p.vy = 0; p.onGround = true; }
        p.face = vbDir(p.side);
    });
    const server = vbServer(s);
    if (server) server.x = server.side === 0 ? 62 : VB.W - 62;
    s.touches = [0, 0];
    s.lastTeam = -1;
    s.lastToucher = null;
    s.rally = [];
    s.fx = '';
    s.quickFor = null;
    s.ballG = 1;
    s.chain = { side: -1, n: 0 };
    s.serveJump = false;
    s.cpuServe = null;
    s.players.forEach((p) => { p.armed = false; p.dive = 0; p.rest = 0; p.swing = 0; p.recv = 0; p.tip = false; p.wall = false; p.wig = []; });
    s.ball.vx = 0; s.ball.vy = 0;
    vbHoldBall(s);
}

function vbHoldBall(s) {
    const server = vbServer(s);
    if (server) {
        s.ball.x = server.x + vbDir(server.side) * 14;
        s.ball.y = server.y - VB.P_R - (server.onGround ? 30 : 22) + (server.onGround ? Math.sin(s.t * 5) * 3 : 0);
    } else { // 發球機
        s.ball.x = VB.W - 70;
        s.ball.y = 250;
    }
}

// --- physics ---------------------------------------------------------------------------

function vbStep(s, dt) {
    s.t += dt;
    s.phaseT += dt;
    s.shake = Math.max(0, s.shake - dt);
    if (s.phase === 'over') { vbStepPlayers(s, dt, true); return; }
    if (s.coop && s.phase !== 'over') {
        s.coop.time -= dt;
        vbStepOrders(s, dt);
        if (s.coop.time <= 0) { vbCoopOver(s); return; }
    }
    vbStepPlayers(s, dt, s.phase !== 'play');
    if (s.phase === 'serve') {
        vbHoldBall(s);
        const server = vbServer(s);
        const ready = s.phaseT > 0.6;
        if (!server) {
            if (s.phaseT > 1.1) vbMachineServe(s);
        } else if (server.ctrl === 'cpu' || server.auto) {
            // the computer: a float serve, or (normal / hard) sometimes a jump serve hit at the top
            if (!s.cpuServe) s.cpuServe = Math.random() < vbSkill(s, server.side).jumpServe ? 'jump' : 'float';
            if (s.cpuServe === 'jump' && s.phaseT > 0.9 && server.onGround && !s.serveJump) { vbJump(s, server); s.serveJump = true; }
            if (s.cpuServe === 'float' && s.phaseT > 1.0) vbServe(s, server, false);
            if (s.cpuServe === 'jump' && s.serveJump && server.vy > -60) vbServe(s, server, true);
        } else if (ready && server.serveCmd) {
            vbServe(s, server, server.serveCmd === 'jump');
        } else if (s.phaseT > 7 && server.onGround) {
            vbServe(s, server, false);
        } else if (s.serveJump && server.onGround && s.phaseT > 0.6) {
            s.serveJump = false; // jumped and didn't hit: try again
        }
        return;
    }
    vbStepBall(s, dt);
    if (s.phase === 'point' && s.phaseT > (s.coop ? 1.0 : 1.6)) vbNextRally(s);
}

function vbStepPlayers(s, dt, frozen) {
    const server = s.phase === 'serve' ? vbServer(s) : null;
    const live = s.phase === 'play';
    s.players.forEach((p) => {
        const c = vbControl(s, p, dt);
        p.auto = !!c.auto;
        p.cool = Math.max(0, p.cool - dt);
        p.swing = Math.max(0, p.swing - dt);
        p.recv = Math.max(0, p.recv - dt);
        p.aim = (c.r ? 1 : 0) - (c.l ? 1 : 0);
        if (!p.onGround && p.aim && p.aim !== p.lastAim) p.wig.push(s.t); // 左右左 in the air (龍捲扣)
        p.lastAim = p.aim;
        if (p.boostDue) { p.boostDue = false; vbBoost(s, p); }
        if (c.jump) { p.lastJT = s.t; vbBoost(s, p); p.boostDue = !!c.jumpTwice && p.onGround; }
        if (p === server) {
            p.vx = 0;
            p.serveCmd = null;
            if (c.jump && p.onGround && s.phaseT > 0.4) { vbJump(s, p); s.serveJump = true; }
            if (c.hit || c.recv || c.over) p.serveCmd = p.onGround ? 'float' : 'jump';
            if (c.hit) p.lastHT = s.t;
        } else if (s.phase === 'over') {
            p.vx = 0;
        } else if (p.dive > 0) {
            p.dive -= dt;
            p.vx = p.diveDir * VB.DIVE_SPEED * Math.max(0.12, p.dive / VB.DIVE_T);
            if (p.dive <= 0) p.rest = VB.DIVE_REST;
        } else if (p.rest > 0) {
            p.rest -= dt;
            p.vx = 0;
            if (c.jump && live) { // 滾翻起身: jump right out of a dive
                p.rest = 0;
                vbJump(s, p);
                if (!p.auto) vbSecret(s, 'roll', p);
            }
        } else {
            const speed = VB.SPEED * (p.ctrl === 'cpu' ? vbSkill(s, p.side).speed : 1);
            p.vx = p.aim * speed;
            if (p.recv > 0 && p.onGround && s.t - p.recvT0 < 0.18) p.vx *= 0.6; // set your feet to pass
            const held = p.recvKind === 'over' ? c.overHeld : c.recvHeld;
            if (held && live && p.recv > 0) p.recv = Math.max(p.recv, 0.05); // holding 接 keeps you ready (but not 完美)
            if ((c.jump || c.jumpHeld) && p.onGround && !frozen) vbJump(s, p);
            if (c.jump && p.onGround && frozen && s.phase !== 'serve') { p.vy = -VB.JUMP * 0.7; p.onGround = false; }
            if (c.hit) {
                if (!p.onGround) {
                    if (p.swing > 0 && s.t - p.lastHT < 0.25 && s.t - p.lastHT > 0.03) p.tip = true; // 扣扣 = 時間差
                    p.swing = 0.3;
                    p.swingT0 = s.t;
                }
                p.lastHT = s.t;
            }
            if ((c.recv || c.over) && live) {
                p.recvKind = c.over ? 'over' : 'under'; // ↑ 上手 / ↓ 下手
                if (!p.onGround) {
                    p.recv = VB.RECV_T;
                    p.recvT0 = s.t;
                    if (Math.abs(p.x - VB.NET_X) < 110 && s.energy[p.side] >= 50) p.wall = true; // 鐵壁
                } else {
                    const pred = vbPredict(s.ball, VB.CONTACT_Y, 1.5);
                    const far = vbSideOf(pred.x) === p.side && Math.abs(pred.x - p.x) > 80 && pred.t < 0.75;
                    const toward = Math.sign(pred.x - p.x);
                    if (far && !c.over && (p.aim === toward || p.auto)) { // 方向+下手 when it's out of reach: dive for it
                        p.dive = VB.DIVE_T;
                        p.diveDir = toward;
                        p.recv = VB.DIVE_T + 0.05;
                        p.recvT0 = s.t;
                        vbEvent(s, 'dive');
                    } else {
                        p.recv = VB.RECV_T;
                        p.recvT0 = s.t;
                    }
                }
            }
            if ((c.jump || c.hit) && !p.onGround && s.t - p.lastJT < VB.COMBO_GAP && s.t - p.lastHT < VB.COMBO_GAP) vbArm(s, p);
        }
        p.vy += VB.G_P * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.y >= VB.GROUND_Y) {
            if (!p.onGround) { p.armed = false; p.tip = false; p.wall = false; p.wig = []; } // landed without using them: the energy stays
            p.y = VB.GROUND_Y; p.vy = 0; p.onGround = true;
        }
        const min = p.side === 0 ? VB.P_R : VB.NET_X + VB.NET_HALF + VB.P_R;
        const max = p.side === 0 ? VB.NET_X - VB.NET_HALF - VB.P_R : VB.W - VB.P_R;
        p.x = vbClamp(p.x, min, max);
        if (Math.abs(p.vx) > 1 && p.onGround && p.dive <= 0) p.walk += dt * 14; else p.walk *= 0.9;
        p.passPose = p.recv > 0 && p.dive <= 0 ? p.recvKind : (s.t - p.poseT < 0.25 ? p.poseKind : '');
        const b = s.ball;
        if (p.dive <= 0 && p.rest <= 0) p.face = Math.abs(b.x - p.x) > 4 ? Math.sign(b.x - p.x) : p.face;
    });
}

function vbFoundSecrets() {
    try { return JSON.parse(localStorage.getItem('vb_secrets') || '[]'); } catch (error) { return []; }
}

function vbRemember(key) {
    const found = vbFoundSecrets();
    if (!found.includes(key) && VB_SECRETS.some((x) => x.key === key)) {
        found.push(key);
        localStorage.setItem('vb_secrets', JSON.stringify(found));
    }
}

function vbSecret(s, key, p) {
    const secret = VB_SECRETS.find((x) => x.key === key);
    if (!secret) return;
    vbPop(s, `隱藏招式・${secret.name}！`, p.x, p.y - 118, '#f9a8d4', 1.15);
    if (!s.found.includes(key)) s.found.push(key);
    vbEvent(s, `secret:${key}`, { text: secret.name, who: p.name, side: p.side });
}

function vbStyle(s, p, points) {
    if (!p) return;
    p.style = (p.style || 0) + points;
}

function vbJump(s, p) {
    p.wig = [];
    p.vy = -VB.JUMP;
    p.onGround = false;
    p.jumpT = s.t;
    p.boosted = false;
}

// 跳跳: a second tap right after taking off goes a bit higher (once per jump).
function vbBoost(s, p) {
    if (p.onGround || p.boosted || p.auto || s.t <= p.jumpT || s.t - p.jumpT > VB.BOOST_T) return;
    p.boosted = true;
    p.vy = -Math.sqrt(p.vy * p.vy + 2 * VB.G_P * VB.BOOST_H);
    vbPop(s, '', p.x, p.y + VB.P_R + VB.P_LEG, '#ffffff', 1, 'ring');
}

// 扣+跳 together in the air with a full bar: the next hit is the 大招.
function vbArm(s, p) {
    if (p.armed || s.phase !== 'play' || s.energy[p.side] < 100) return;
    p.armed = true;
    vbPop(s, '大招！', p.x, p.y - 64, '#fb923c', 1.1);
    vbEvent(s, 'charge');
}

function vbGain(s, side, amount) {
    const before = s.energy[side];
    s.energy[side] = Math.min(100, before + amount * (vbSkill(s, side).gain || 1));
    if (before < 100 && s.energy[side] >= 100) {
        const p = vbTeam(s, side).find((q) => q.ctrl !== 'cpu') || vbTeam(s, side)[0];
        if (p) vbPop(s, '大招集滿！', p.x, p.y - 90, '#fb923c', 1.05);
        vbEvent(s, 'full');
    }
}

function vbStepBall(s, dt) {
    const b = s.ball;
    const prevSide = vbSideOf(b.x);
    b.vy += VB.G * (s.ballG || 1) * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.spin += (b.vx / VB.BALL_R) * dt;
    const R = VB.BALL_R;
    if (s.phase === 'play' && (b.x < -R * 2 || b.x > VB.W + R * 2)) { vbOut(s); return; }
    // net: the band on top bounces up, the rest is a wall
    if (Math.abs(b.x - VB.NET_X) < VB.NET_HALF + R && b.y > VB.NET_TOP - R) {
        if (b.y < VB.NET_TOP && b.vy > 0) {
            if (s.phase === 'play' && b.vy > 150) vbEvent(s, 'net');
            b.vy = -Math.abs(b.vy) * 0.45;
            b.vx *= 0.7;
            b.y = VB.NET_TOP - R;
            // a ball on the tape always tips off one side (it can't sit on top of the net)
            const away = Math.sign(b.x - VB.NET_X) || (Math.random() < 0.5 ? -1 : 1);
            if (Math.abs(b.vx) < 70) b.vx = away * vbRand(70, 120);
        } else {
            b.x = b.x < VB.NET_X ? VB.NET_X - VB.NET_HALF - R : VB.NET_X + VB.NET_HALF + R;
            b.vx = -b.vx * 0.35;
            if (s.phase === 'play') vbEvent(s, 'net');
        }
    }
    if (vbSideOf(b.x) !== prevSide && b.y < VB.NET_TOP) { s.touches = [0, 0]; s.lastToucher = null; s.rally = []; }
    if (s.phase === 'play') {
        for (const p of s.players) {
            if (p.cool > 0) continue;
            const diving = p.dive > 0;
            // 下手: you get low and meet it at the waist; 上手: above your head; neither: wherever it hits you
            let ready = null;
            if (p.onGround && !diving) {
                if (p.recv > 0) ready = p.recvKind;
                else if (p.auto) ready = s.lastTeam === p.side && s.touches[p.side] === 1 ? 'over' : 'under';
            }
            const cy = diving ? p.y + 12 : ready === 'under' ? p.y + 4 : ready === 'over' ? p.y - 30 : p.y - 4;
            const reach = R + VB.P_R + (diving ? 16 : 4);
            const dx = b.x - p.x;
            const dy = b.y - cy;
            if (ready === 'under' && b.y < p.y - 22) continue; // still above you: let it come down to your arms
            if (dx * dx + dy * dy < reach * reach && b.y < p.y + (diving ? 30 : ready === 'under' ? 16 : 6)) {
                p.touchKind = ready;
                vbTouch(s, p);
                if (s.phase !== 'play') break;
            }
        }
    }
    if (b.y + R >= VB.FLOOR) {
        b.y = VB.FLOOR - R;
        s.ballG = 1;
        if (s.phase === 'play') {
            if (b.x < VB.COURT_L || b.x > VB.COURT_R) vbOut(s); else vbLanded(s, vbSideOf(b.x));
        }
        b.vy = -Math.abs(b.vy) * 0.42;
        b.vx *= 0.65;
        if (Math.abs(b.vy) < 40) b.vy = 0;
    }
}

// Velocity to send the ball up to apexY and down to (tx, landY).
function vbLob(bx, by, tx, apexY, landY) {
    const apex = Math.min(apexY, by - 12);
    const vy = -Math.sqrt(2 * VB.G * (by - apex));
    const T = -vy / VB.G + Math.sqrt(2 * Math.max(0, landY - apex) / VB.G);
    return { vx: (tx - bx) / T, vy };
}

function vbYAt(bx, by, vx, vy, x) {
    const t = (x - bx) / vx;
    return t < 0 ? -Infinity : by + vy * t + 0.5 * VB.G * t * t;
}

// A lob over the net that clears it.
function vbOver(bx, by, tx, apex) {
    let a = apex;
    for (let i = 0; i < 6; i += 1) {
        const v = vbLob(bx, by, tx, a, VB.FLOOR - VB.BALL_R);
        const edge = VB.NET_HALF + VB.BALL_R + 2;
        const clear = VB.NET_TOP - VB.BALL_R - 10;
        if (vbYAt(bx, by, v.vx, v.vy, VB.NET_X - Math.sign(v.vx) * edge) < clear
            && vbYAt(bx, by, v.vx, v.vy, VB.NET_X + Math.sign(v.vx) * edge) < clear) return v;
        a -= 45;
    }
    return vbLob(bx, by, tx, a, VB.FLOOR - VB.BALL_R);
}

function vbSpikeTarget(s, side) {
    const dir = vbDir(side);
    if (s.coop && side === 0 && s.coop.orders.length) {
        const order = s.coop.orders.reduce((best, o) => (o.ttl < best.ttl ? o : best));
        return order.x + vbRand(-25, 25);
    }
    const foes = vbTeam(s, 1 - side);
    let best = VB.NET_X + dir * 200;
    let bestGap = -1;
    const looks = vbSkill(s, side).aim || 6;
    for (let i = 0; i < looks; i += 1) {
        const x = VB.NET_X + dir * vbRand(110, 410);
        const gap = Math.min(...foes.map((f) => Math.abs(f.x - x)), 999);
        if (gap > bestGap) { bestGap = gap; best = x; }
    }
    return best;
}

function vbTouch(s, p) {
    const b = s.ball;
    const side = p.side;
    const dir = vbDir(side);
    const airborne = !p.onGround && p.y < VB.GROUND_Y - 30;
    const attackIn = s.lastTeam === 1 - side && s.lastKind === 'spike' && b.vx * dir < 0 && s.fx !== 'tip';
    const serveIn = s.serveBall && s.lastTeam === 1 - side;
    s.serveBall = false;
    if (airborne && Math.abs(p.x - VB.NET_X) < 85 && b.y < VB.NET_TOP + 40) {
        if (serveIn) { vbFault(s, side, '攔發球犯規！', p); return; } // you may not block a serve
        if (attackIn && vbBlock(s, p)) return;
    }
    if (s.lastTeam !== side) { s.touches[side] = 0; s.lastToucher = null; s.rally = []; }
    const teamSize = vbTeam(s, side).length;
    if (teamSize > 1 && s.lastToucher === p.id && s.touches[side] > 0) { vbFault(s, side, '連擊！', p); return; }
    s.touches[side] += 1;
    if (s.touches[side] > 3) { vbFault(s, side, '四次擊球！', p); return; }
    const incoming = s.lastTeam === 1 - side ? s.fx : '';
    const incomingAttack = s.lastTeam === 1 - side && s.lastKind === 'spike';
    s.lastTeam = side;
    s.lastToucher = p.id;
    s.rally.push(p.id);
    s.touchSeq += 1;
    p.cool = 0.32;
    s.ballG = 1;
    const n = s.touches[side];
    const quickTarget = s.quickFor === p.id;
    s.quickFor = null;
    const superOn = airborne && p.armed && s.energy[side] >= 100;
    s.fx = '';
    if (airborne && (p.swing > 0 || superOn || quickTarget) && !(p.recv > 0 && p.swing <= 0)) {
        s.lastKind = 'spike';
        vbAttack(s, p, { superOn, quickTarget, n });
        b.spin += dir * 2;
        return;
    }
    // everything else is a 接 / 舉: people have to press 接 in time, or it just bounces off them
    const human = !p.auto;
    const lv = human ? VB_LEVELS[s.level] : vbSkill(s, side);
    const timing = s.t - p.recvT0;
    const fx = VB_FX[incoming] || VB_FX[''];
    let pressed = !human || p.recv > 0 || p.dive > 0;
    const perfect = human ? pressed && timing >= VB.RECV_PERFECT[0] && timing <= VB.RECV_PERFECT[1] : true;
    const style = p.dive > 0 ? 'under' : (p.touchKind || (airborne ? 'over' : 'under')); // 上手 / 下手
    const headHit = !pressed && p.onGround && b.y < p.y - 20; // standing there and it hits your head: no save
    let scrappy = false;
    if (!pressed && !headHit) { // forgot 接 and it hit your arms or body: sometimes you still get a piece of it
        const hard = incomingAttack ? (fx.power >= 2 ? 0.3 : 0.7) : 1;
        if (Math.random() < lv.assist * hard) { pressed = true; scrappy = true; }
    }
    let take;
    if (!human) take = fx.take[1] * lv.take;
    else if (scrappy || !incoming || fx.power === 0) take = 1; // an ordinary ball you pressed for always comes up
    else take = Math.min(1, fx.take[0] * (perfect ? 1.1 : 0.95) + (s.level === 'easy' ? 0.08 : 0));
    const overVsSpike = human && style === 'over' && incomingAttack && fx.power >= 1 && incoming !== 'tip';
    if (overVsSpike) take *= perfect ? 0.6 : 0.4; // 上手 against a hard spike: it rips through your fingers
    if (p.dive > 0) take += 0.12;
    p.poseKind = style;
    p.poseT = s.t;
    if (!pressed || Math.random() > take) {
        vbShank(s, p, pressed, incomingAttack && incoming, overVsSpike);
        s.lastKind = 'shank';
        s.chain = { side: -1, n: 0 };
        return;
    }
    // where it goes depends on where it hit you: the net side of your arms sends it forward, the back side back
    const rel = vbClamp((b.x - p.x) * dir, -40, 40);
    const sloppy = human && (!perfect || (n === 2 && style === 'under'));
    const neat = human && style === 'over' && !incomingAttack; // 上手 on a soft ball goes where you aim it
    let kind;
    if (scrappy) vbPop(s, '勉強接到！', p.x, p.y - 70, '#fde68a');
    if (n <= 2 && incomingAttack && VB_DIG_REWARD[incoming] && !scrappy) vbDigReward(s, p, incoming, perfect && human);
    if (p.dive > 0) {
        kind = 'bump';
        const v = vbLob(b.x, b.y, VB.NET_X - dir * vbRand(110, 150) + dir * rel * 2.5, vbRand(70, 105), VB.CONTACT_Y);
        b.vx = v.vx; b.vy = v.vy;
        vbPop(s, incomingAttack ? '飛撲救球！！' : '救球！', b.x, b.y - 34, '#86efac', 1.15);
        vbGain(s, side, VB_ENERGY.save);
        vbStyle(s, p, 15);
        vbEvent(s, 'hit');
    } else if (n === 1) {
        kind = 'bump';
        const ideal = VB.NET_X - dir * vbRand(118, 145);
        const tx = ideal + dir * rel * (human ? (neat ? 2 : 3.4) : 0.6) + (sloppy ? vbRand(-60, 60) * (neat ? 0.35 : 1) : 0) + (human ? 0 : vbRand(-1, 1) * lv.noise * 1.5);
        const apex = sloppy && !neat ? vbRand(170, 230) : vbRand(95, 130);
        const v = vbLob(b.x, b.y, vbClamp(tx, 30, VB.W - 30), apex, VB.CONTACT_Y);
        b.vx = v.vx; b.vy = v.vy;
        if (human && perfect && !incomingAttack) { vbPop(s, neat ? '完美上手！' : '完美接球！', b.x, b.y - 30, '#a7f3d0'); vbGain(s, side, VB_ENERGY.perfectPass); vbStyle(s, p, 5); }
        else if (!incomingAttack) vbPop(s, neat ? '上手接球！' : sloppy ? '接到了…' : '接起來！', b.x, b.y - 30, '#ffffff');
        s.chain = human && perfect ? { side, n: 1 } : { side: -1, n: 0 };
        vbEvent(s, 'hit');
    } else if (n === 2) {
        kind = 'set';
        const hitter = vbTeam(s, side).find((q) => q !== p && !q.onGround && q.vy < 260
            && Math.abs(q.x - VB.NET_X) < 200 && s.t - q.jumpT < 0.5);
        if (hitter) { // 快攻: a teammate is already up at the net, so set it straight to their hand
            const tAp = Math.max(0, -hitter.vy / VB.G_P);
            const T = vbClamp(tAp + 0.03, 0.16, 0.42);
            const hx = vbClamp(hitter.x + hitter.vx * T, 30, VB.W - 30);
            const hy = hitter.y + hitter.vy * T + 0.5 * VB.G_P * T * T - 18;
            b.vx = (hx - dir * 6 - b.x) / T;
            b.vy = (hy - b.y - 0.5 * VB.G * T * T) / T;
            s.quickFor = hitter.id;
            vbPop(s, '快攻！', b.x, b.y - 30, '#67e8f9', 1.15);
        } else {
            const tx = VB.NET_X - dir * vbRand(62, 82) + dir * rel * (human ? 2.2 : 0.3) + (sloppy ? vbRand(-55, 55) : 0);
            const v = vbLob(b.x, b.y, tx, sloppy ? vbRand(110, 200) : vbRand(135, 160), VB.SPIKE_Y);
            b.vx = v.vx; b.vy = v.vy;
            vbPop(s, human && style === 'under' ? '下手舉球…' : human && perfect ? '完美舉球！' : '舉！', b.x, b.y - 30, '#bfdbfe');
        }
        s.chain = human && perfect && style === 'over' && s.chain.side === side && s.chain.n === 1 ? { side, n: 2 } : { side: -1, n: 0 };
        if (human && perfect && style === 'over') vbStyle(s, p, 5);
        vbEvent(s, 'set');
    } else {
        kind = 'free';
        const v = vbOver(b.x, b.y, s.coop ? vbSpikeTarget(s, side) : VB.NET_X + dir * vbRand(190, 330), vbRand(110, 150));
        b.vx = v.vx; b.vy = v.vy;
        vbPop(s, '送過去', b.x, b.y - 30, '#e2e8f0');
        s.chain = { side: -1, n: 0 };
        vbEvent(s, 'hit');
    }
    s.lastKind = kind;
    p.recv = 0;
    b.spin += dir * 2;
}

// It hit you and you didn't 接 (or it was too hard to hold): it flies off somewhere.
function vbShank(s, p, pressed, hard, fingers) {
    const b = s.ball;
    const head = b.y < p.y - 20;
    b.vx = (Math.random() < 0.5 ? -1 : 1) * vbRand(90, 280);
    b.vy = -vbRand(hard ? 160 : 240, hard ? 330 : 430);
    const text = fingers ? '上手接不住扣球！用下手' : pressed ? (hard ? '太強了！彈飛了' : '沒接好！') : (head ? '用頭接？！' : '沒按接！');
    vbPop(s, text, p.x, p.y - 70, '#fca5a5', 1.1);
    vbEvent(s, 'net');
}

// Got a hard one back: energy, 精彩分, and points in 合作挑戰.
function vbDigReward(s, p, fx, perfectHuman) {
    const reward = VB_DIG_REWARD[fx] || 0;
    const big = (VB_FX[fx]?.power || 1) >= 2;
    vbGain(s, p.side, Math.round(reward * 0.4));
    vbStyle(s, p, reward);
    if (s.coop) s.coop.score += reward * 2;
    const label = big ? `${VB_FX[fx].label}被接起來了！` : '好防守！';
    vbPop(s, `${label} +${reward}`, p.x, p.y - 96, '#86efac', big ? 1.3 : 1.05);
    if (big && perfectHuman) { // 逆轉之火: a perfect 接 of their 大招 fills the bar and lights your next attack
        s.energy[p.side] = 100;
        s.fire[p.side] = true;
        vbSecret(s, 'fire', p);
    }
    vbEvent(s, 'score');
}

function vbAttack(s, p, { superOn, quickTarget, n }) {
    const b = s.ball;
    const side = p.side;
    const dir = vbDir(side);
    const timing = s.t - p.swingT0;
    const human = !p.auto;
    const perfect = p.swing > 0 && timing >= VB.PERFECT_T[0] && timing <= VB.PERFECT_T[1] - 0.04;
    const wiggle = p.wig.filter((t) => s.t - t < 0.9).length >= 3;
    let speed;
    let label;
    let color = '#fde047';
    let scale = 1.25;
    let tx = null;
    let big = false;
    if (superOn) {
        const partner = vbTeam(s, side).find((q) => q !== p && !q.onGround && Math.abs(q.x - p.x) < 180);
        s.energy[side] = 0;
        p.armed = false;
        s.fx = partner ? 'double' : 'super';
        speed = partner ? 1240 : 1060;
        label = partner ? '合體大招！！' : '流星扣！！';
        color = partner ? '#f0abfc' : '#fb923c';
        big = true;
        vbStyle(s, p, partner ? 60 : 40);
        if (partner) vbStyle(s, partner, 40);
        vbEvent(s, partner ? 'double' : 'super');
    } else if (s.chain.side === side && s.chain.n === 2 && perfect && human) {
        s.fx = 'triple';
        speed = 1040;
        label = '完美三連！！';
        color = '#fef08a';
        big = true;
        vbSecret(s, 'triple', p);
        vbStyle(s, p, 50);
        vbEvent(s, 'super');
    } else if (s.fire[side]) {
        s.fire[side] = false;
        s.fx = 'fire';
        speed = 1000;
        label = '逆轉之火！！';
        color = '#f97316';
        big = true;
        vbStyle(s, p, 35);
        vbEvent(s, 'super');
    } else if (wiggle && s.energy[side] >= 50 && human) {
        s.energy[side] -= 50;
        s.fx = 'tornado';
        s.ballG = 2.3;
        speed = 860;
        label = '龍捲扣！！';
        color = '#5eead4';
        scale = 1.4;
        tx = VB.NET_X + dir * vbRand(260, 380);
        vbSecret(s, 'tornado', p);
        vbStyle(s, p, 30);
        vbEvent(s, 'super');
    } else if (p.tip) {
        s.fx = 'tip';
        p.tip = false;
        if (human) vbSecret(s, 'tip', p);
        const v = vbOver(b.x, b.y, VB.NET_X + dir * vbRand(45, 95), vbRand(185, 215));
        b.vx = v.vx; b.vy = v.vy;
        p.swing = 0;
        vbPop(s, '時間差！吊球', b.x, b.y - 32, '#c4b5fd', 1.15);
        vbStyle(s, p, 15);
        vbEvent(s, 'set');
        return;
    } else if (quickTarget) {
        s.fx = 'quick';
        speed = vbRand(860, 920);
        label = '快攻！！';
        color = '#67e8f9';
        vbGain(s, side, VB_ENERGY.quick);
        vbStyle(s, p, 15);
        vbEvent(s, 'spike');
    } else if (perfect) {
        s.fx = 'perfect';
        speed = vbRand(880, 940);
        label = '完美扣殺！';
        vbGain(s, side, VB_ENERGY.perfect);
        vbStyle(s, p, 10);
        vbEvent(s, 'spike');
    } else if (p.swing > 0 && timing > 0.18) {
        s.fx = 'soft';
        speed = vbRand(540, 600);
        label = '太早了…輕扣';
        color = '#e2e8f0';
        scale = 0.95;
        vbEvent(s, 'hit');
    } else {
        speed = vbRand(710, 790);
        label = n === 1 ? '直接攻擊！' : '扣殺！';
        vbEvent(s, 'spike');
    }
    if (big) {
        s.shake = 0.32;
        s.flash = s.t;
        s.slowUntil = s.t + 0.22;
        vbEvent(s, 'cutin', { text: label.replace(/！+$/, ''), who: p.name, side, color });
    }
    if (n === 3 && new Set(s.rally).size >= 3 && s.fx !== 'soft') {
        vbPop(s, '完美配合！', p.x, p.y - 100, '#a7f3d0', 1.05);
        vbGain(s, side, VB_ENERGY.teamwork);
        vbStyle(s, p, 10);
    }
    s.chain = { side: -1, n: 0 };
    // where it goes: hold toward the other side = deep, hold back = sharp at the net, nothing = the open spot
    const forward = human ? p.aim * dir : 0;
    const risky = forward > 0 && !big && s.fx !== 'perfect' && s.fx !== 'quick'; // only an ordinary spike aimed deep can go long
    if (tx === null) {
        if (forward > 0) tx = VB.NET_X + dir * vbRand(330, 455); // deep: hits the corner… or goes long
        else if (forward < 0) tx = VB.NET_X + dir * vbRand(85, 150);
        else tx = vbSpikeTarget(s, side);
    }
    const lo = side === 0 ? VB.NET_X + 60 : VB.COURT_L + 22;
    const hi = side === 0 ? VB.COURT_R - 22 : VB.NET_X - 60;
    if (!risky) tx = vbClamp(tx, lo, hi);
    const G = VB.G * (s.ballG || 1);
    const land = VB.FLOOR - VB.BALL_R;
    const clear = VB.NET_TOP - VB.BALL_R - 6;
    const netEdge = VB.NET_X + dir * (VB.NET_HALF + VB.BALL_R + 2);
    let hs = speed * (human ? 1 : vbSkill(s, side).power || 1); // horizontal speed
    let vy = 0;
    for (let k = 0; k < 5; k += 1) {
        const t = Math.max(0.05, Math.abs(tx - b.x) / hs);
        vy = (land - b.y - 0.5 * G * t * t) / t;
        const tn = Math.max(0.01, Math.abs(netEdge - b.x) / hs);
        if (b.y + vy * tn + 0.5 * G * tn * tn <= clear) break; // straight down onto the target clears the net
        vy = (clear - b.y - 0.5 * G * tn * tn) / tn; // lift it over the net…
        if (risky) break;
        const T = (-vy + Math.sqrt(vy * vy + 2 * G * Math.max(0, land - b.y))) / G;
        const lx = b.x + dir * hs * T;
        if (lx >= lo && lx <= hi) break;
        hs = Math.max(380, Math.abs(tx - b.x) / T); // …and ease off so it still comes down on the target
    }
    b.vx = dir * hs;
    b.vy = vy;
    p.swing = 0;
    p.tip = false;
    s.shakeNext = true;
    vbPop(s, label, b.x, b.y - 32, color, big ? 1.6 : scale);
}

// 攔網: whoever is up at the net against the other team's attack. Two up together = 雙人攔網, which
// even stops a 流星扣; a 合體大招 goes through anything.
function vbBlock(s, p) {
    const b = s.ball;
    const side = p.side;
    const dir = vbDir(side);
    const wall = vbTeam(s, side).filter((q) => !q.onGround && q.y < VB.GROUND_Y - 30 && Math.abs(q.x - VB.NET_X) < 110);
    const double = wall.length >= 2;
    const power = VB_FX[s.fx]?.power ?? 1;
    const iron = wall.find((q) => q.wall && s.energy[side] >= 50);
    if (iron) {
        s.energy[side] -= 50;
        iron.wall = false;
        if (!iron.auto) vbSecret(s, 'wall', iron);
    }
    if (!iron && (power >= 3 || (power === 2 && !double))) {
        wall.forEach((q) => { q.cool = 0.5; });
        b.vx *= 0.85;
        vbPop(s, '破攔！！', p.x, p.y - 60, '#fca5a5', 1.3);
        vbEvent(s, 'net');
        return true; // the ball goes on
    }
    if (!iron && power >= 1 && Math.random() < (double ? 0.1 : 0.25)) {
        // 打手: it rips off the blocker's fingers and drops behind them — their side can still dig it
        const R = VB.BALL_R;
        b.x = VB.NET_X - dir * (VB.NET_HALF + R + 2);
        b.y = Math.min(b.y, VB.NET_TOP - R - 4);
        b.vx = -dir * vbRand(80, 190);
        b.vy = -vbRand(260, 400);
        s.lastTeam = side;
        s.touches = [0, 0]; // a block touch is not one of the three
        s.lastToucher = null;
        s.rally = [];
        s.lastKind = 'block';
        s.fx = '';
        s.ballG = 1;
        s.quickFor = null;
        s.touchSeq += 1;
        wall.forEach((q) => { q.cool = 0.45; });
        const hitter = s.players.find((q) => q.side !== side && !q.onGround && Math.abs(q.x - VB.NET_X) < 200);
        if (hitter) vbStyle(s, hitter, 10);
        vbPop(s, '打手！球掉到後面', p.x, p.y - 64, '#fdba74', 1.2);
        vbEvent(s, 'net');
        return true;
    }
    b.vx = dir * vbRand(150, 250);
    b.vy = vbRand(40, 140);
    b.y = Math.min(b.y, VB.NET_TOP - VB.BALL_R - 4);
    s.lastTeam = side;
    s.touches = [0, 0];
    s.lastToucher = null;
    s.rally = [];
    s.lastKind = 'block';
    s.fx = '';
    s.ballG = 1;
    s.quickFor = null;
    s.touchSeq += 1;
    wall.forEach((q) => { q.cool = 0.35; });
    s.shake = 0.22;
    vbPop(s, iron ? '鐵壁！！' : double ? '雙人攔網！！' : '攔網！', p.x, p.y - 64, iron ? '#e2e8f0' : double ? '#c4b5fd' : '#93c5fd', iron || double ? 1.45 : 1.25);
    wall.forEach((q) => vbStyle(s, q, double ? 20 : 25));
    vbGain(s, side, double ? VB_ENERGY.doubleBlock : VB_ENERGY.block);
    vbEvent(s, 'block');
    return true;
}

function vbFault(s, side, text, p) {
    vbPop(s, text, p.x, p.y - 70, '#fca5a5', 1.2);
    if (s.coop) { vbCoopDrop(s, text); return; }
    vbPoint(s, 1 - side, text);
}

function vbLanded(s, side) {
    if (s.shakeNext) { s.shake = 0.28; s.shakeNext = false; }
    vbPop(s, '', s.ball.x, VB.FLOOR, '#ffffff', 1, 'ring');
    if (s.coop) {
        if (side === 0) vbCoopDrop(s, '掉球了');
        else if (s.lastTeam === 0) vbCoopLanded(s);
        else { s.phase = 'point'; s.phaseT = 0; } // the machine's own ball bounced back: nothing happens
        return;
    }
    vbPoint(s, 1 - side, `${VB_TEAMS[1 - side].name}得分！`);
}

// 出界: whoever touched it last loses the point (off a blocker's hands = 打手出界, the attackers' point).
function vbOut(s) {
    const loser = s.lastTeam < 0 ? 1 : s.lastTeam;
    const text = s.lastKind === 'block' ? '打手出界！' : '出界！';
    const x = vbClamp(s.ball.x, 40, VB.W - 40);
    vbPop(s, 'OUT', x, VB.FLOOR - 40, '#fca5a5', 1.4);
    if (s.coop) {
        if (loser === 0) vbCoopDrop(s, '出界');
        else { s.phase = 'point'; s.phaseT = 0; }
        return;
    }
    vbPoint(s, 1 - loser, text);
}

function vbPoint(s, winner, text) {
    s.phase = 'point';
    s.phaseT = 0;
    s.serveBall = false;
    s.score[winner] += 1;
    s.scoreAt = s.scoreAt || [-9, -9];
    s.scoreAt[winner] = s.t;
    s.msg = { text, t: s.t, color: VB_TEAMS[winner].color };
    vbEvent(s, 'whistle');
    if (winner !== s.servingTeam) {
        s.servingTeam = winner;
        s.serverIdx[winner] = (s.serverIdx[winner] + 1) % Math.max(1, vbTeam(s, winner).length);
    }
    const [a, b] = s.score;
    const lead = Math.abs(a - b);
    if ((Math.max(a, b) >= s.target && lead >= 2) || Math.max(a, b) >= s.target + 5) {
        s.winner = a > b ? 0 : 1;
    }
}

function vbNextRally(s) {
    if (s.winner >= 0) {
        s.phase = 'over';
        s.phaseT = 0;
        s.msg = { text: `${VB_TEAMS[s.winner].name}獲勝！`, t: s.t, color: VB_TEAMS[s.winner].color, big: true };
        vbEvent(s, 'win');
        return;
    }
    s.phase = 'serve';
    s.phaseT = 0;
    s.msg = null;
    s.shakeNext = false;
    vbPlaceForServe(s);
}

// The spot in the receivers' court that is furthest from any of them.
function vbServeGap(s, side) {
    const them = vbTeam(s, 1 - side);
    let best = null;
    let far = -1;
    for (let d = 170; d <= 415; d += 35) {
        const x = VB.NET_X + vbDir(side) * d;
        const room = Math.min(...them.map((p) => Math.abs(p.x - x)));
        if (room > far) { far = room; best = x; }
    }
    return best + vbRand(-15, 15);
}

function vbServe(s, server, jump) {
    const dir = vbDir(server.side);
    const b = s.ball;
    const lv = server.auto ? vbSkill(s, server.side) : null;
    const gap = lv && Math.random() < (lv.place || 0) ? vbServeGap(s, server.side) : null; // the computer aims
    s.fx = '';
    if (jump && !server.onGround) {
        const thunder = !server.auto && s.energy[server.side] >= 50;
        if (thunder) { s.energy[server.side] -= 50; vbSecret(s, 'thunder', server); }
        const speed = (thunder ? vbRand(900, 960) : vbRand(640, 700)) * (lv?.serve || 1);
        const tx = gap ?? VB.NET_X + dir * vbRand(250, 420);
        const t = Math.abs(tx - b.x) / speed;
        let vy = (VB.FLOOR - VB.BALL_R - b.y - 0.5 * VB.G * t * t) / t;
        const tn = Math.max(0.05, Math.abs(VB.NET_X + dir * (VB.NET_HALF + VB.BALL_R + 2) - b.x) / speed);
        const clear = VB.NET_TOP - VB.BALL_R - 10;
        if (b.y + vy * tn + 0.5 * VB.G * tn * tn > clear) vy = (clear - b.y - 0.5 * VB.G * tn * tn) / tn;
        b.vx = dir * speed;
        b.vy = vy;
        s.fx = thunder ? 'thunder' : 'jumpserve';
        vbPop(s, thunder ? '雷霆發球！！' : '跳發！', b.x, b.y - 30, thunder ? '#fde047' : '#fef3c7', thunder ? 1.4 : 1.1);
        if (thunder) { s.shake = 0.25; s.flash = s.t; vbEvent(s, 'cutin', { text: '雷霆發球', who: server.name, side: server.side, color: '#fde047' }); }
        vbEvent(s, thunder ? 'super' : 'spike');
    } else {
        const v = vbOver(b.x, b.y, gap ?? VB.NET_X + dir * vbRand(150, 390), vbRand(70, 130));
        b.vx = v.vx;
        b.vy = v.vy;
        vbEvent(s, 'hit');
    }
    s.phase = 'play';
    s.phaseT = 0;
    s.lastTeam = server.side;
    s.lastToucher = server.id;
    s.touches = [0, 0];
    s.touches[server.side] = 1;
    s.rally = [];
    s.touchSeq += 1;
    s.lastKind = jump ? 'spike' : 'serve';
    s.serveBall = true; // until the other side touches it: blocking it is a fault
    s.serveJump = false;
    server.cool = 0.5;
    server.serveCmd = null;
}

// --- 合作挑戰 ----------------------------------------------------------------------------

function vbMachineServe(s) {
    const elapsed = VB_COOP_SECONDS - s.coop.time;
    const hard = vbClamp(elapsed / VB_COOP_SECONDS, 0, 1);
    const tx = vbRand(80, 420);
    const v = Math.random() < 0.2 + hard * 0.35 + (s.level === 'hell' ? 0.35 : 0)
        ? vbOver(s.ball.x, s.ball.y, tx, vbRand(170, 215))   // flatter, faster
        : vbOver(s.ball.x, s.ball.y, tx, vbRand(60, 140));
    s.ball.vx = v.vx;
    s.ball.vy = v.vy;
    s.phase = 'play';
    s.phaseT = 0;
    s.lastTeam = 1;
    s.lastToucher = 'machine';
    s.touches = [0, 0];
    s.rally = [];
    s.touchSeq += 1;
    vbEvent(s, 'machine');
}

function vbSpawnOrder(s) {
    const c = s.coop;
    if (c.orders.length >= 3) return;
    const humans = s.players.length;
    const kinds = humans > 1 ? ['any', 'spike', 'spike', 'combo', 'combo'] : ['any', 'any', 'spike', 'spike', 'combo'];
    // three lanes between the net and the ball machine, so zones never overlap
    const free = [VB.NET_X + 82, VB.NET_X + 194, VB.NET_X + 306].filter((lane) => c.orders.every((o) => Math.abs(o.x - lane) > 60));
    if (!free.length) return;
    const x = free[Math.floor(Math.random() * free.length)] + vbRand(-4, 4);
    const ttl = vbRand(19, 25) * (s.level === 'hell' ? 0.7 : 1);
    c.orders.push({ id: ++c.orderId, kind: kinds[Math.floor(Math.random() * kinds.length)], x, w: 104, ttl, max: ttl });
}

function vbStepOrders(s, dt) {
    const c = s.coop;
    c.nextOrder -= dt;
    if (c.nextOrder <= 0) { vbSpawnOrder(s); c.nextOrder = vbRand(6, 9); }
    c.orders.forEach((o) => { o.ttl -= dt; });
    c.orders.filter((o) => o.ttl <= 0).forEach((o) => {
        c.score = Math.max(0, c.score - 30);
        vbPop(s, `${VB_ORDER_KINDS[o.kind].label}過期 −30`, o.x, VB.FLOOR - 60, '#fca5a5');
        vbEvent(s, 'fail');
    });
    c.orders = c.orders.filter((o) => o.ttl > 0);
}

function vbCoopLanded(s) {
    const c = s.coop;
    const x = s.ball.x;
    const distinct = new Set(s.rally).size;
    const combo = s.rally.length >= 3 && (s.players.length < 2 || distinct >= 2);
    const mult = 1 + Math.min(c.streak, 4) * 0.25;
    const hit = c.orders.find((o) => Math.abs(o.x - x) <= o.w / 2 + 6
        && (o.kind === 'any' || (o.kind === 'spike' && s.lastKind === 'spike') || (o.kind === 'combo' && combo)));
    let gained;
    if (hit) {
        const base = VB_ORDER_KINDS[hit.kind].base;
        const tip = Math.round(base * 0.5 * (hit.ttl / hit.max));
        gained = Math.round((base + tip) * mult);
        c.orders = c.orders.filter((o) => o !== hit);
        c.done += 1;
        vbPop(s, `${VB_ORDER_KINDS[hit.kind].icon} ${VB_ORDER_KINDS[hit.kind].label}完成 +${gained}`, x, VB.FLOOR - 70, VB_ORDER_KINDS[hit.kind].color, 1.3);
        vbEvent(s, 'order');
        if (c.orders.length < 2) c.nextOrder = Math.min(c.nextOrder, 1.5);
    } else {
        gained = Math.round(15 * mult);
        vbPop(s, `過網 +${gained}`, x, VB.FLOOR - 60, '#e2e8f0');
        vbEvent(s, 'score');
    }
    c.score += gained;
    s.coopAt = s.t;
    c.streak += 1;
    if (c.streak >= 2) s.msg = { text: `連續 ${c.streak} 球！×${(1 + Math.min(c.streak, 4) * 0.25).toFixed(2).replace(/0$/, '')}`, t: s.t, color: '#fde047' };
    s.phase = 'point';
    s.phaseT = 0;
}

function vbCoopDrop(s, text) {
    const c = s.coop;
    c.score = Math.max(0, c.score - 20);
    c.streak = 0;
    s.msg = { text: `${text} −20`, t: s.t, color: '#fca5a5' };
    vbEvent(s, 'fail');
    s.phase = 'point';
    s.phaseT = 0;
}

function vbCoopStars(s) {
    const score = s.coop.score;
    return score >= 1150 ? 3 : score >= 700 ? 2 : score >= 300 ? 1 : 0;
}

function vbCoopOver(s) {
    s.coop.time = 0;
    s.coop.stars = vbCoopStars(s);
    s.phase = 'over';
    s.phaseT = 0;
    s.msg = { text: `時間到！${'★'.repeat(s.coop.stars)}${'☆'.repeat(3 - s.coop.stars)}`, t: s.t, color: '#fde047', big: true };
    vbEvent(s, 'win');
    const best = Number(localStorage.getItem('vb_coop_best') || 0);
    if (s.coop.score > best && vb.role !== 'guest') localStorage.setItem('vb_coop_best', String(s.coop.score));
}

// --- controls -------------------------------------------------------------------------

function vbLocalKeys(ctrl) {
    const k = vb.keys;
    if (ctrl === 'kb2') return k.kb2;
    const solo = !(vb.lobby?.local2);
    const parts = solo || vb.role === 'guest' ? [k.kb1, k.kb2, k.touch] : [k.kb1, k.touch];
    return {
        l: parts.some((p) => p.l), r: parts.some((p) => p.r), j: parts.some((p) => p.j), h: parts.some((p) => p.h), b: parts.some((p) => p.b), u: parts.some((p) => p.u),
        jc: parts.reduce((a, p) => a + p.jc, 0), hc: parts.reduce((a, p) => a + p.hc, 0), bc: parts.reduce((a, p) => a + p.bc, 0), uc: parts.reduce((a, p) => a + (p.uc || 0), 0),
    };
}

function vbControl(s, p, dt) {
    if (p.ctrl === 'cpu') return vbAI(s, p, dt);
    let keys;
    if (p.ctrl === 'net') {
        keys = vb.net.inputs[p.user];
        if (!keys || (p.user && !vb.net.members.includes(p.user) && vb.role === 'host')) return vbAI(s, p, dt); // left: the computer takes over
    } else {
        keys = vbLocalKeys(p.ctrl);
    }
    const jc = keys.jc || 0;
    const hc = keys.hc || 0;
    const bc = keys.bc || 0;
    const uc = keys.uc || 0;
    if (p.jcSeen === null) { p.jcSeen = jc; p.hcSeen = hc; p.bcSeen = bc; p.ucSeen = uc; }
    const out = { l: !!keys.l, r: !!keys.r, jump: jc > p.jcSeen, jumpTwice: jc > p.jcSeen + 1, jumpHeld: !!keys.j, hit: hc > p.hcSeen,
        recv: bc > (p.bcSeen ?? bc), recvHeld: !!keys.b, over: uc > (p.ucSeen ?? uc), overHeld: !!keys.u, auto: false };
    p.ucSeen = uc;
    p.jcSeen = jc;
    p.hcSeen = hc;
    p.bcSeen = bc;
    return out;
}

// Where will the ball be when it comes down to height y?
function vbPredict(b, levelY, maxT = 3) {
    let { x, y, vx, vy } = b;
    let t = 0;
    const dt = 1 / 60;
    const R = VB.BALL_R;
    while (t < maxT) {
        vy += VB.G * dt; x += vx * dt; y += vy * dt; t += dt;
        if (Math.abs(x - VB.NET_X) < VB.NET_HALF + R && y > VB.NET_TOP) { vx = -vx * 0.35; x = x < VB.NET_X ? VB.NET_X - VB.NET_HALF - R : VB.NET_X + VB.NET_HALF + R; }
        if (vy > 0 && y >= levelY) return { x, y, t };
    }
    return { x, y, t };
}

function vbAI(s, p, dt) {
    const out = { l: false, r: false, jump: false, jumpHeld: false, hit: false, recv: false, over: false, auto: true };
    const lv = vbSkill(s, p.side);
    const ai = p.ai;
    const dir = vbDir(p.side);
    const home = vbHome(s, p);
    const b = s.ball;
    const team = vbTeam(s, p.side);
    const front = team.length > 1 && team.reduce((best, q) => (Math.abs(vbHome(s, q) - VB.NET_X) < Math.abs(vbHome(s, best) - VB.NET_X) ? q : best), team[0]) === p;
    if (s.phase === 'serve') {
        if (vbServer(s) === p) return out;
        ai.target = home;
        ai.mode = 'idle';
    } else if (s.phase !== 'play') {
        ai.target = home;
        ai.mode = 'idle';
    } else {
        if (ai.key !== s.touchSeq) { // something new happened: decide again what to try this time
            ai.key = s.touchSeq;
            const fx = VB_FX[s.fx] || VB_FX[''];
            const attack = s.lastTeam !== p.side && s.lastKind === 'spike';
            const offHands = s.lastTeam === p.side && s.lastKind === 'block'; // dropped behind the block: usually saved, not always
            const miss = attack ? Math.random() > Math.min(0.97, lv.dig * fx.dig) : Math.random() < (offHands ? (1 - lv.dig) * 0.5 : lv.shank);
            ai.err = miss ? (Math.random() < 0.5 ? -1 : 1) * vbRand(55, 95) : vbRand(-lv.noise, lv.noise);
            ai.wantSpike = Math.random() < (team.length > 1 ? lv.attack : lv.solo || lv.attack);
            ai.block = Math.random() < lv.block * (team.length > 1 ? 1 : 0.75); // alone, a block leaves the court empty
            ai.quick = Math.random() < lv.quick;
            ai.dive = Math.random() < lv.dive;
            ai.hitAt = vbRand(lv.hit[0], lv.hit[1]);
            ai.judge = Math.random() < lv.judge;
            ai.t = 0;
        }
        ai.t -= dt;
        if (ai.mode === 'block') {
            const behind = vbSideOf(b.x) === p.side && (b.x - p.x) * dir < 0; // it got past, or dropped off the hands
            if (!p.onGround && !behind) { ai.t = 1; ai.upBlock = true; } // up for a block: stay with it
            else if (ai.upBlock) { ai.t = Math.min(ai.t, lv.react); ai.upBlock = false; } // then turn round for the ball at once
        }
        if (ai.t <= 0) {
            ai.t = lv.react * vbRand(0.7, 1.3);
            const mine = vbSideOf(b.x) === p.side;
            const coming = mine || b.vx * dir < 0;
            const pred = coming ? vbPredict(b, VB.CONTACT_Y) : null;
            const theirs = s.lastTeam === 1 - p.side && !mine;
            const fromThem = s.lastTeam === 1 - p.side;
            const land = pred ? vbPredict(b, VB.FLOOR - VB.BALL_R) : null;
            const goingOut = land && (land.x < VB.COURT_L - 4 || land.x > VB.COURT_R + 4);
            const theirTouches = s.touches[1 - p.side];
            const blocker = team.length > 1 ? front && theirTouches >= 1 : theirTouches >= 2; // alone: wait until they set
            if (theirs && blocker && ai.block && !s.serveBall && s.lastKind !== 'spike') {
                // they are building an attack: go up at the net to block it
                ai.mode = 'block';
                ai.target = VB.NET_X - dir * 40;
            } else if (!pred || vbSideOf(pred.x) !== p.side || (fromThem && goingOut && ai.judge)) {
                if (fromThem && goingOut && ai.judge && ai.mode !== 'leave' && mine) vbPop(s, '出界，不接', p.x, p.y - 60, '#cbd5e1', 0.85);
                if (fromThem && goingOut && ai.judge) { ai.mode = 'leave'; ai.target = p.x; } else {
                ai.mode = 'idle';
                ai.target = home;
                }
            } else {
                const ours = s.lastTeam === p.side && mine;
                const touches = ours ? s.touches[p.side] : 0;
                const blocked = ours ? s.lastToucher : null;
                const free = team.filter((q) => q.id !== blocked);
                const responder = free.reduce((best, q) => (Math.abs(q.x - pred.x) < Math.abs(best.x - pred.x) ? q : best), free[0] || p);
                if (responder === p) {
                    ai.mode = 'receive';
                    ai.target = pred.x - dir * 8 + ai.err;
                    ai.landT = s.t + pred.t;
                    if (ai.wantSpike && (touches === 2 || (touches === 1 && s.lastKind === 'set'))) {
                        const sp = vbPredict(b, VB.SPIKE_Y);
                        if (vbSideOf(sp.x) === p.side && Math.abs(sp.x - VB.NET_X) < 270) {
                            ai.mode = 'spike';
                            ai.target = sp.x - dir * 12 + ai.err * 0.4;
                            ai.spikeT = s.t + sp.t;
                        }
                    }
                } else if (p.id === blocked) {
                    // just touched it: step past the ball, away from whoever takes the next touch (touching again is 連擊)
                    ai.mode = 'clear';
                    const away = Math.sign(pred.x - responder.x) || -dir;
                    const lo = p.side === 0 ? 40 : VB.NET_X + 40;
                    const hi = p.side === 0 ? VB.NET_X - 40 : VB.W - 40;
                    let target = pred.x + away * 100;
                    if (target < lo || target > hi) target = pred.x - away * 100;
                    ai.target = Math.abs(p.x - pred.x) > 90 ? p.x : vbClamp(target, lo, hi);
                } else if (touches === 1 && ai.quick && ai.wantSpike) {
                    // 快攻: be up at the net when the setter touches it
                    ai.mode = 'quick';
                    ai.target = VB.NET_X - dir * 70;
                    ai.setT = s.t + pred.t;
                } else {
                    ai.mode = 'support';
                    ai.target = touches >= 1 ? VB.NET_X - dir * 105 : home;
                }
            }
        }
    }
    const dx = ai.target - p.x;
    if (dx > 7) out.r = true; else if (dx < -7) out.l = true;
    if (s.phase !== 'play') return out;
    const full = s.energy[p.side] >= 100;
    if (ai.mode === 'spike') {
        const left = ai.spikeT - s.t;
        if (p.onGround && left < 0.36 && left > 0.12 && Math.abs(dx) < 60) out.jump = true;
        // one swing per jump: a second press in the air would turn the spike into a 時間差 tip
        if (!p.onGround && ai.swungAt !== p.jumpT && Math.hypot(b.x - p.x, b.y - p.y) < ai.hitAt) {
            ai.swungAt = p.jumpT;
            out.hit = true;
            if (full && Math.random() < lv.super) out.jump = true; // 扣+跳 = 大招
            else if (Math.random() < lv.tip) p.tip = true; // 時間差
            ai.mode = 'idle';
        }
    } else if (ai.mode === 'quick') {
        const left = ai.setT - s.t;
        if (p.onGround && left < 0.26 && left > 0 && Math.abs(dx) < 50) out.jump = true;
        if (!p.onGround && full && Math.random() < lv.super * 0.05) { out.hit = true; out.jump = true; }
    } else if (ai.mode === 'block') {
        const attacker = vbTeam(s, 1 - p.side).find((q) => !q.onGround && Math.abs(q.x - VB.NET_X) < 230 && q.vy < 200);
        if (p.onGround && attacker && s.t - attacker.jumpT > lv.react * 0.6 + 0.04 && Math.abs(dx) < 40) out.jump = true;
    } else if (ai.mode === 'receive' && p.onGround && ai.dive) {
        const left = ai.landT - s.t;
        const speed = VB.SPEED * lv.speed;
        const gap = Math.abs(dx);
        if (left > 0.05 && left < 0.42 && gap > speed * left + 20 && gap < speed * left + 190) { out.recv = true; ai.dive = false; }
    }
    return out;
}

// --- loop & drawing -----------------------------------------------------------------------

function vbShowStage() {
    const wrap = document.getElementById('game-stage-wrap');
    const root = document.getElementById('game-root');
    if (!wrap) return;
    wrap.removeAttribute('hidden');
    if (root) root.innerHTML = '';
    vbRenderStageButtons();
    vbResize();
    cancelAnimationFrame(vb.raf);
    vb.last = performance.now();
    vb.raf = requestAnimationFrame(vbFrame);
}

function vbRenderStageButtons() {
    const bar = document.getElementById('game-bar');
    if (!bar) return;
    const host = vb.role !== 'guest';
    const s = host ? vb.s : vb.snap;
    const over = s?.phase === 'over';
    bar.innerHTML = `
        ${host ? `<button type="button" class="court-btn court-btn--sm" onclick="${over ? 'vbStart()' : 'vbPause()'}"><i class="fas fa-${over ? 'redo' : (vb.paused ? 'play' : 'pause')}"></i> ${over ? '再來一場' : (vb.paused ? '繼續' : '暫停')}</button>` : ''}
        ${host ? '<button type="button" class="court-btn court-btn--sm court-btn--ghost" onclick="vbBackToLobby()"><i class="fas fa-th-large"></i> 回大廳</button>' : '<button type="button" class="court-btn court-btn--sm court-btn--ghost" onclick="vbLeaveRoom()"><i class="fas fa-sign-out-alt"></i> 離開</button>'}
        <button type="button" class="court-btn court-btn--sm court-btn--ghost" onclick="vbToggleSound()" aria-label="音效"><i class="fas fa-volume-${vb.sound ? 'up' : 'mute'}"></i></button>
        <button type="button" class="court-btn court-btn--sm court-btn--ghost" onclick="vbFullscreen()" aria-label="全螢幕" ${document.fullscreenEnabled ? '' : 'hidden'}><i class="fas fa-expand"></i></button>`;
}

function vbPause(force) {
    if (!vb.s || vb.role === 'guest') return;
    vb.paused = force === true ? true : !vb.paused;
    vb.last = performance.now();
    vbRenderStageButtons();
}

function vbBackToLobby() {
    vb.s = null;
    vb.paused = false;
    cancelAnimationFrame(vb.raf);
    vbRenderLobby();
    if (vb.role === 'host') vbNetSchedule();
}

function vbToggleSound() {
    vb.sound = !vb.sound;
    localStorage.setItem('vb_sound', vb.sound ? '1' : '0');
    vbRenderStageButtons();
}

function vbFullscreen() {
    const el = document.getElementById('game-stage-wrap');
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else el.requestFullscreen?.().then(() => (vbIsTouch() ? screen.orientation?.lock?.('landscape') : null)).catch(() => {});
}

function vbResize() {
    const canvas = document.getElementById('game-canvas');
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || VB.W;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(w * dpr * VB.H / VB.W);
}

function vbFrame(now) {
    const section = document.getElementById('game');
    const wrap = document.getElementById('game-stage-wrap');
    if (!section || section.style.display === 'none' || wrap?.hasAttribute('hidden')) {
        if (vb.role === 'host' && vb.s && !vb.paused) { // keep the online game going while the host looks elsewhere
            vb.raf = requestAnimationFrame(vbFrame);
            const dt = Math.min(0.05, (now - vb.last) / 1000);
            vb.last = now;
            vbAdvance(dt);
        }
        return;
    }
    const dt = Math.min(0.05, (now - vb.last) / 1000);
    vb.last = now;
    let view;
    if (vb.role === 'guest') {
        view = vbGuestView(dt);
    } else if (vb.s) {
        if (!vb.paused) vbAdvance(dt);
        view = vb.s;
    }
    if (view) vbDraw(view, dt, undefined, { meId: vb.role === 'guest' ? `u:${vbMe()}` : `u:${vb.lobby?.host || vbMe()}` });
    vb.raf = requestAnimationFrame(vbFrame);
}

function vbAdvance(dt) {
    const s = vb.s;
    const before = s.phase;
    vb.acc += dt * (s.t < (s.slowUntil || 0) ? 0.35 : 1); // big moves play in slow motion for a moment
    let steps = 0;
    while (vb.acc >= VB.STEP && steps < 8) { vbStep(s, VB.STEP); vb.acc -= VB.STEP; steps += 1; }
    if (steps === 8) vb.acc = 0;
    if (before !== s.phase && (s.phase === 'over' || before === 'over')) vbRenderStageButtons();
    if (before !== 'over' && s.phase === 'over') vbSubmitScore(s);
    vbPlayEvents(s.events);
    s.pops = s.pops.filter((p) => s.t - p.t0 < 1.4);
}

function vbPop(s, text, x, y, color, scale = 1, kind = 'text') {
    s.pops.push({ id: ++s.popId, text, x, y, color, scale, kind, t0: s.t });
}

// Something happened (sound + effects). Events carry where the ball was; big moves also a cut-in.
function vbEvent(s, kind, info) {
    s.events.push({ id: ++s.eventId, kind, x: Math.round(s.ball.x), y: Math.round(s.ball.y), ...(info || {}) });
    if (s.events.length > 12) s.events.shift();
}

function vbPlayEvents(events) {
    (events || []).forEach((e) => {
        if (e.id > vb.lastEvent) {
            vb.lastEvent = e.id;
            vbSound(e.kind.startsWith('secret:') ? 'order' : e.kind);
            if (typeof vbArtEvent === 'function') vbArtEvent(e);
            if (e.kind.startsWith('secret:')) vbRemember(e.kind.slice(7));
        }
    });
}

// Drawing lives in game_art.js.

// --- sound ------------------------------------------------------------------------------

function vbSound(kind) {
    if (!vb.sound) return;
    try {
        vb.audio = vb.audio || new (window.AudioContext || window.webkitAudioContext)();
        const ctx = vb.audio;
        if (ctx.state !== 'running') ctx.resume(); // phones stop it after a call or when the app was in the background
        const now = ctx.currentTime;
        const tone = (freq, at, len, type = 'sine', vol = 0.15, to = null) => {
            const o = ctx.createOscillator();
            const g = ctx.createGain();
            o.type = type;
            o.frequency.setValueAtTime(freq, now + at);
            if (to) o.frequency.exponentialRampToValueAtTime(to, now + at + len);
            g.gain.setValueAtTime(vol, now + at);
            g.gain.exponentialRampToValueAtTime(0.0001, now + at + len);
            o.connect(g).connect(ctx.destination);
            o.start(now + at);
            o.stop(now + at + len + 0.02);
        };
        ({
            hit: () => tone(420, 0, 0.09, 'triangle', 0.2, 260),
            set: () => tone(620, 0, 0.1, 'sine', 0.16, 520),
            spike: () => { tone(180, 0, 0.16, 'square', 0.12, 70); tone(900, 0, 0.05, 'triangle', 0.1); },
            net: () => tone(150, 0, 0.12, 'sawtooth', 0.06),
            whistle: () => { tone(2100, 0, 0.12, 'sine', 0.08); tone(2300, 0.14, 0.2, 'sine', 0.08); },
            score: () => tone(660, 0, 0.12, 'sine', 0.12, 880),
            order: () => { tone(660, 0, 0.1, 'triangle', 0.15); tone(990, 0.1, 0.16, 'triangle', 0.15); },
            fail: () => tone(300, 0, 0.25, 'sawtooth', 0.07, 140),
            machine: () => tone(240, 0, 0.12, 'square', 0.05, 380),
            win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.12, 0.2, 'triangle', 0.13)),
        }[kind] || (() => {}))();
    } catch (error) { /* no audio */ }
}

// --- keyboard & touch ---------------------------------------------------------------------

const VB_KEYMAP = {
    // 1P: A/D move, W 上手, S 下手, Space jump, Left Shift 扣
    KeyA: ['kb1', 'l'], KeyD: ['kb1', 'r'], KeyW: ['kb1', 'u'], KeyS: ['kb1', 'b'], Space: ['kb1', 'j'], ShiftLeft: ['kb1', 'h'],
    // 2P: ←/→ move, ↑ 上手, ↓ 下手, Enter jump, Right Shift 扣
    ArrowLeft: ['kb2', 'l'], ArrowRight: ['kb2', 'r'], ArrowUp: ['kb2', 'u'], ArrowDown: ['kb2', 'b'],
    Enter: ['kb2', 'j'], NumpadEnter: ['kb2', 'j'], ShiftRight: ['kb2', 'h'], Numpad0: ['kb2', 'h'], Slash: ['kb2', 'h'],
};
const VB_COUNTER = { j: 'jc', h: 'hc', b: 'bc', u: 'uc' };

function vbGameVisible() {
    const section = document.getElementById('game');
    const wrap = document.getElementById('game-stage-wrap');
    return section && section.style.display !== 'none' && wrap && !wrap.hasAttribute('hidden');
}

function vbBindInput() {
    if (vb.bound) return;
    vb.bound = true;
    const onKey = (down) => (event) => {
        if (!vbGameVisible()) return;
        if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
        if (down && event.code === 'Escape') { vbPause(); return; }
        const map = VB_KEYMAP[event.code];
        if (!map) return;
        event.preventDefault();
        const keys = vb.keys[map[0]];
        if (down && !keys[map[1]] && VB_COUNTER[map[1]]) keys[VB_COUNTER[map[1]]] += 1;
        keys[map[1]] = down;
    };
    document.addEventListener('keydown', onKey(true));
    document.addEventListener('keyup', onKey(false));
    window.addEventListener('blur', () => { Object.values(vb.keys).forEach((k) => { k.l = k.r = k.j = k.h = k.b = k.u = false; }); });
    window.addEventListener('resize', vbResize);
    document.addEventListener('fullscreenchange', () => setTimeout(vbResize, 50));
    document.querySelectorAll('[data-vb-touch]').forEach((btn) => {
        const key = btn.dataset.vbTouch;
        const press = (down) => (event) => {
            event.preventDefault();
            const keys = vb.keys.touch;
            const parts = key === 'sp' ? ['j', 'h'] : [key]; // 大招 button = 扣+跳 at once
            parts.forEach((k) => {
                if (down && !keys[k] && VB_COUNTER[k]) keys[VB_COUNTER[k]] += 1;
                keys[k] = down;
            });
            btn.classList.toggle('is-down', down);
        };
        btn.addEventListener('pointerdown', press(true));
        ['pointerup', 'pointercancel', 'pointerleave'].forEach((type) => btn.addEventListener(type, press(false)));
    });
}

// --- online: rooms, invites, sync ------------------------------------------------------------

async function vbEnsureRoom() {
    if (vb.role === 'host' && vb.room) return vb.room;
    const room = await apiJson('/api/game/rooms', { method: 'POST' });
    vb.role = 'host';
    vb.room = room;
    vb.net = { ...vb.net, members: [], invited: [], declined: [], inputs: {} };
    vb.lobby.host = vbMe();
    vbNetSchedule();
    return room;
}

async function vbInvite(username, button) {
    try {
        const room = await vbEnsureRoom();
        const res = await apiJson(`/api/game/rooms/${room.id}/invite`, { method: 'POST', body: { username } });
        vb.net.invited = res.invited;
        vb.net.declined = vb.net.declined.filter((u) => u !== username);
        showToast(`已邀請 ${vbName(username)}`);
        vbRenderLobby();
    } catch (error) {
        showToast(error.message, 'error');
        if (button) button.disabled = false;
    }
}

function vbNetSchedule() {
    clearTimeout(vb.net.timer);
    if (!vb.role) return;
    const playing = vb.role === 'host' ? !!vb.s : vb.room?.status === 'playing';
    vb.net.timer = setTimeout(vbNetTick, playing ? VB_NET_MS_PLAY : VB_NET_MS_LOBBY);
}

async function vbNetTick() {
    if (!vb.role || !vb.room) return;
    if (vb.net.busy) { vbNetSchedule(); return; }
    vb.net.busy = true;
    try {
        if (vb.role === 'host') await vbHostSync(); else await vbGuestSync();
    } catch (error) {
        if (error.payload?.closed || error.status === 404 || error.status === 403) {
            vbRoomClosed(vb.role === 'guest' ? '房主關掉房間了' : '房間關了');
            return;
        }
    } finally {
        vb.net.busy = false;
    }
    vbNetSchedule();
}

async function vbHostSync() {
    const humans = vbHumans();
    const body = {
        status: vb.s ? 'playing' : 'lobby',
        lobby: { ...vb.lobby, sides: vb.lobby.sides, members: vb.net.members, humans: humans.map(({ id, ctrl, user, name, side }) => ({ id, ctrl, user, name, side })) },
    };
    if (vb.s) body.state = vbSnapshot(vb.s);
    const res = await apiJson(`/api/game/rooms/${vb.room.id}/sync`, { method: 'POST', body });
    const before = `${vb.net.members.join()}|${vb.net.invited.join()}|${(res.declined || []).join()}`;
    vb.net.inputs = res.inputs || {};
    const joined = (res.members || []).filter((u) => !vb.net.members.includes(u));
    vb.net.members = res.members || [];
    vb.net.invited = res.invited || [];
    vb.net.declined = res.declined || [];
    joined.forEach((u) => showToast(`${vbName(u)} 加入了${vb.s ? '（下一場上場）' : ''}`));
    if (!vb.s && before !== `${vb.net.members.join()}|${vb.net.invited.join()}|${vb.net.declined.join()}`) vbRenderLobby();
}

function vbSnapshot(s) {
    const r = (v) => Math.round(v * 10) / 10;
    return {
        mode: s.mode, target: s.target, t: r(s.t), phase: s.phase, phaseT: r(s.phaseT), paused: vb.paused,
        score: s.score, touches: s.touches, lastTeam: s.lastTeam, servingTeam: s.servingTeam, shake: r(s.shake),
        serverId: vbServer(s)?.id || null, energy: s.energy, fx: s.fx, flash: s.flash, winner: s.winner,
        scoreAt: s.scoreAt, coopAt: s.coopAt,
        ball: { x: r(s.ball.x), y: r(s.ball.y), vx: r(s.ball.vx), vy: r(s.ball.vy), spin: r(s.ball.spin) },
        players: s.players.map((p) => ({ id: p.id, side: p.side, ctrl: p.ctrl, user: p.user, name: p.name, num: p.num,
            x: r(p.x), y: r(p.y), vx: r(p.vx), vy: r(p.vy), onGround: p.onGround, face: p.face, sw: p.swing > 0, walk: r(p.walk),
            dive: r(p.dive), rest: r(p.rest), diveDir: p.diveDir, rcv: p.recv > 0, rk: p.passPose, armed: p.armed, wl: p.wall, style: p.style })),
        pops: s.pops.map((p) => ({ ...p, x: r(p.x), y: r(p.y), t0: r(p.t0) })),
        events: s.events,
        msg: s.msg,
        coop: s.coop ? { time: r(s.coop.time), score: s.coop.score, streak: s.coop.streak, done: s.coop.done, stars: s.coop.stars,
            orders: s.coop.orders.map((o) => ({ ...o, x: r(o.x), ttl: r(o.ttl) })) } : null,
    };
}

async function vbGuestSync() {
    const keys = vbLocalKeys('kb1');
    const res = await apiJson(`/api/game/rooms/${vb.room.id}/sync`, { method: 'POST', body: { input: keys } });
    const wasPlaying = vb.room?.status === 'playing' && vb.snap;
    vb.room = res;
    if (res.state && res.status === 'playing') {
        if (!vb.snap || res.state.t !== vb.snap.t) { vb.snap = res.state; vb.snapAt = performance.now(); }
        if (!wasPlaying) { vbShowStage(); }
        vbPlayEvents(res.state.events);
    } else if (wasPlaying || !document.querySelector('.vb-lobby')) {
        vb.snap = null;
        cancelAnimationFrame(vb.raf);
        vbRenderLobby();
    } else if (document.getElementById('game')?.style.display !== 'none') {
        vbRenderLobby();
    }
}

// What a guest draws: the host's last picture, moved on a little so it looks smooth.
function vbGuestView(dt) {
    const snap = vb.snap;
    if (!snap) return null;
    const age = Math.min(0.2, (performance.now() - vb.snapAt) / 1000);
    const ball = { ...snap.ball };
    if (snap.phase === 'play' && !snap.paused) {
        ball.x += snap.ball.vx * age;
        ball.y = Math.min(VB.FLOOR - VB.BALL_R, ball.y + snap.ball.vy * age + 0.5 * VB.G * age * age);
        ball.spin += (snap.ball.vx / VB.BALL_R) * age;
    }
    const players = snap.players.map((p) => {
        const d = vb.disp[p.id] || (vb.disp[p.id] = { x: p.x, y: p.y });
        const tx = p.x + (snap.paused ? 0 : p.vx * age);
        const ty = Math.min(VB.GROUND_Y, p.y + (snap.paused || p.onGround ? 0 : p.vy * age + 0.5 * VB.G_P * age * age));
        const k = Math.min(1, dt * 18);
        d.x += (tx - d.x) * k;
        d.y += (ty - d.y) * k;
        return { ...p, x: d.x, y: d.y };
    });
    return { ...snap, t: snap.t + age, ball, players };
}

async function vbJoinRoom(roomId, host = '') {
    try {
        if (vb.role === 'host') await vbLeaveRoom(true);
        const room = await apiJson(`/api/game/rooms/${roomId}/join`, { method: 'POST' }).catch(async (error) => {
            // The host may have reopened the game since this invitation: join the room that's open now.
            if (error.status !== 404) throw error;
            const newer = (await apiJson('/api/game/invites')).find((i) => i.host === host);
            if (!newer) throw error;
            return apiJson(`/api/game/rooms/${newer.room}/join`, { method: 'POST' });
        });
        vb.role = 'guest';
        vb.room = room;
        vb.s = null;
        vb.snap = null;
        vb.disp = {};
        vb.lastEvent = 0;
        vbHideInvite();
        if (!vb.lobby) vb.lobby = vbDefaultLobby();
        showSection('game');
        vbRenderLobby();
        vbNetSchedule();
    } catch (error) {
        showToast(error.message, 'error');
        vbHideInvite();
    }
}

async function vbLeaveRoom(silent = false) {
    const room = vb.room;
    clearTimeout(vb.net.timer);
    const wasHost = vb.role === 'host';
    vb.role = null;
    vb.room = null;
    vb.snap = null;
    vb.net = { ...vb.net, members: [], invited: [], declined: [], inputs: {} };
    if (room) { try { await apiJson(`/api/game/rooms/${room.id}/leave`, { method: 'POST' }); } catch (error) { /* gone already */ } }
    if (!silent) {
        if (wasHost && vb.s) { /* keep playing alone */ } else { vb.s = null; cancelAnimationFrame(vb.raf); }
        vb.lobby = vbDefaultLobby();
        if (!vb.s) vbRenderLobby();
    }
}

function vbRoomClosed(text) {
    clearTimeout(vb.net.timer);
    const guest = vb.role === 'guest';
    vb.role = null;
    vb.room = null;
    vb.snap = null;
    if (guest) { cancelAnimationFrame(vb.raf); vb.lobby = vbDefaultLobby(); vbRenderLobby(); }
    showToast(text);
}

// Invitations show up anywhere on the site.
function startGameInvites() {
    if (!currentRole() || vb.inviteTimer) return;
    const poll = async () => {
        if (document.hidden || vb.role === 'guest') return;
        try {
            const invites = await apiJson('/api/game/invites');
            const fresh = invites.find((i) => !vb.inviteSeen.has(i.room));
            if (fresh) vbShowInvite(fresh);
            else if (vb.shownInvite && !invites.some((i) => i.room === vb.shownInvite)) vbHideInvite();
        } catch (error) { /* offline */ }
    };
    poll();
    vb.inviteTimer = setInterval(poll, 5000);
}

function vbShowInvite(invite) {
    const box = document.getElementById('game-invite');
    if (!box || vb.shownInvite === invite.room) return;
    vb.shownInvite = invite.room;
    box.innerHTML = `
        ${userAvatar(invite.host)}
        <div class="game-invite__text"><strong>${escapeHtml(vbName(invite.host))}</strong> 邀請你一起玩排球派對 🏐</div>
        <div class="game-invite__actions">
            <button type="button" class="court-btn court-btn--sm court-btn--ghost" onclick="vbDeclineInvite('${escapeHtml(invite.room)}')">不要</button>
            <button type="button" class="court-btn court-btn--sm court-btn--primary" onclick="vbJoinRoom('${escapeHtml(invite.room)}', '${escapeHtml(invite.host)}')">加入</button>
        </div>`;
    box.hidden = false;
    vbSound('order');
}

function vbHideInvite() {
    const box = document.getElementById('game-invite');
    if (vb.shownInvite) vb.inviteSeen.add(vb.shownInvite);
    vb.shownInvite = null;
    if (box) box.hidden = true;
}

async function vbDeclineInvite(roomId) {
    vbHideInvite();
    try { await apiJson(`/api/game/rooms/${roomId}/decline`, { method: 'POST' }); } catch (error) { /* gone */ }
}

function loadGamePage() {
    vbOpen();
}
