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
};
VB.GROUND_Y = VB.FLOOR - VB.P_R - VB.P_LEG;

const VB_TEAMS = [
    { name: '橘隊', color: '#f05a28', light: '#ff8a5c', dark: '#b8400f' },
    { name: '藍隊', color: '#2f6fd6', light: '#5b93ee', dark: '#1c4a9c' },
];
const VB_LEVELS = {
    // dig: chance to get a spike back; shank: chance to misjudge an easy ball
    easy: { label: '簡單', react: 0.26, noise: 22, speed: 0.8, attack: 0.45, dig: 0.3, shank: 0.12 },
    normal: { label: '普通', react: 0.15, noise: 12, speed: 0.92, attack: 0.78, dig: 0.5, shank: 0.06 },
    hard: { label: '困難', react: 0.08, noise: 5, speed: 1.04, attack: 0.95, dig: 0.68, shank: 0.025 },
};
const VB_ORDER_KINDS = {
    any: { label: '任意', icon: '🏐', base: 60, color: '#22c55e' },
    spike: { label: '扣殺', icon: '⚡', base: 100, color: '#f59e0b' },
    combo: { label: '三傳', icon: '🤝', base: 150, color: '#a855f7' },
};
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

function vbBlankKeys() { return { l: false, r: false, j: false, h: false, jc: 0, hc: 0 }; }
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
    if (vb.s && vb.role !== 'guest' && !vb.paused && vb.s.phase !== 'over' && !vb.room) vbPause(true);
}

function vbRenderLobby() {
    const box = document.getElementById('game-root');
    if (!box) return;
    document.getElementById('game-stage-wrap')?.setAttribute('hidden', '');
    const lobby = vb.role === 'guest' ? (vb.room?.lobby || {}) : vb.lobby;
    const guest = vb.role === 'guest';
    const humans = guest ? (lobby.humans || []) : vbHumans();
    const seg = (name, value, options) => `<div class="pc-seg" role="radiogroup">${options.map(([v, label]) => `
        <button type="button" class="pc-seg__btn${String(value) === String(v) ? ' is-active' : ''}" ${guest ? 'disabled' : ''} onclick="vbSet('${name}', '${v}')">${label}</button>`).join('')}</div>`;
    const sizeRow = (side) => `<div class="vb-row"><span class="vb-dot" style="background:${VB_TEAMS[side].color}"></span>${VB_TEAMS[side].name}
        ${seg(`size${side}`, lobby.size?.[side], [[1, '1 人'], [2, '2 人'], [3, '3 人']])}</div>`;
    const online = vbOnlineFriends();
    const invited = new Set(vb.net.invited);
    const declined = new Set(vb.net.declined);
    const members = new Set(guest ? (lobby.members || []) : vb.net.members);
    const best = Number(localStorage.getItem('vb_coop_best') || 0);
    box.innerHTML = `
        <div class="vb-lobby">
            <section class="card vb-card">
                <h4 class="vb-card__title"><i class="fas fa-sliders-h"></i> 怎麼玩</h4>
                ${guest ? `<p class="vb-wait"><i class="fas fa-hourglass-half"></i> 等 ${escapeHtml(vbName(vb.room?.host || ''))} 開始…（房主設定）</p>` : ''}
                <div class="vb-field"><span>模式</span>${seg('mode', lobby.mode, [['versus', '⚔️ 對戰'], ['coop', '🤝 合作挑戰']])}</div>
                ${lobby.mode === 'coop' ? `
                    <p class="vb-help">大家在同一邊，對面是發球機。對面場上會跳出「訂單」：<b>⚡扣殺</b>要扣進去、<b>🤝三傳</b>要接→舉→扣三下而且不能同一人連續碰、<b>🏐任意</b>落進去就好。越快完成小費越多，連續成功還有加倍。兩分鐘內拿最高分！${best ? `<br>這台裝置的最高分：<b>${best}</b>` : ''}</p>
                    <div class="vb-field"><span>電腦隊友</span>${seg('coopCpu', lobby.coopCpu, [[0, '不要'], [1, '1 位'], [2, '2 位']])}</div>`
                : `
                    <p class="vb-help">第一下自動是<b>接</b>、第二下是<b>舉</b>，在空中按<b>扣</b>就會扣殺。同一隊最多碰三下，同一人不能連續碰（連擊）。先到 ${lobby.target} 分、領先兩分的隊伍贏。</p>
                    <div class="vb-field"><span>每邊人數（不夠的電腦補）</span>${sizeRow(0)}${sizeRow(1)}</div>
                    <div class="vb-field"><span>打到幾分</span>${seg('target', lobby.target, [[7, '7 分'], [11, '11 分'], [15, '15 分']])}</div>`}
                <div class="vb-field"><span>電腦強度</span>${seg('level', lobby.level, Object.entries(VB_LEVELS).map(([k, v]) => [k, v.label]))}</div>
                <div class="vb-keys">
                    <div><b>1P</b> <kbd>A</kbd><kbd>D</kbd> 移動　<kbd>W</kbd> 跳　<kbd>S</kbd> 扣 / 發球${lobby.local2 ? '' : '（也可以用方向鍵）'}</div>
                    ${lobby.local2 ? '<div><b>2P</b> <kbd>←</kbd><kbd>→</kbd> 移動　<kbd>↑</kbd> 跳　<kbd>↓</kbd> 扣 / 發球</div>' : ''}
                    <div class="vb-keys__touch">手機：畫面下方有按鈕。</div>
                </div>
            </section>
            <section class="card vb-card">
                <h4 class="vb-card__title"><i class="fas fa-users"></i> 玩家</h4>
                <ul class="vb-players">
                    ${humans.map((p) => `
                        <li>
                            ${p.user ? userAvatar(p.user) : '<span class="member-avatar fb-avatar fb-avatar--sm vb-p2">2P</span>'}
                            <span class="vb-players__name">${escapeHtml(p.name)}${p.user === vbMe() ? '<small>（你）</small>' : ''}</span>
                            <span class="vb-tag" style="--tag:${VB_TAG_COLORS[p.ctrl === 'net' && p.user === lobby.host ? 'kb1' : p.ctrl]}">${p.ctrl === 'kb2' ? '同鍵盤' : (p.user === lobby.host ? '房主' : (p.ctrl === 'net' ? '線上' : '1P'))}</span>
                            ${lobby.mode === 'versus' ? `<button type="button" class="vb-side" style="--team:${VB_TEAMS[p.side].color}" ${guest ? 'disabled' : ''} onclick="vbSwapSide('${escapeHtml(p.id)}')" title="換邊">${VB_TEAMS[p.side].name}</button>` : ''}
                            ${!guest && p.ctrl === 'kb2' ? '<button type="button" class="vb-x" onclick="vbSet(\'local2\', \'0\')" aria-label="移除 2P"><i class="fas fa-times"></i></button>' : ''}
                        </li>`).join('')}
                </ul>
                ${guest ? '' : `
                    ${vb.lobby.local2 ? '' : '<button type="button" class="court-btn vb-add" onclick="vbSet(\'local2\', \'1\')"><i class="fas fa-keyboard"></i> 加一個同鍵盤的 2P</button>'}
                    <div class="vb-invite">
                        <div class="vb-invite__head">邀請線上的隊友 <small>${online.length ? `${online.length} 人在線上` : '目前沒有人在線上'}</small></div>
                        ${online.length ? `<ul class="vb-online">${online.map((m) => `
                            <li>${userAvatar(m.username)}<span>${escapeHtml(vbName(m.username))}</span>
                                ${members.has(m.username) ? '<em class="vb-ok">已加入</em>'
                                    : invited.has(m.username) ? '<em>邀請中…</em>'
                                    : `<button type="button" class="court-btn court-btn--sm" onclick="vbInvite('${escapeHtml(m.username)}', this)">${declined.has(m.username) ? '再邀一次' : '邀請'}</button>`}
                                ${declined.has(m.username) && !invited.has(m.username) ? '<small class="vb-no">這次不方便</small>' : ''}
                            </li>`).join('')}</ul>` : '<p class="vb-help">隊友上線時這裡會出現，也可以先找人用同一台鍵盤玩。</p>'}
                    </div>`}
                <div class="vb-actions">
                    ${vb.role ? `<button type="button" class="court-btn court-btn--ghost" onclick="vbLeaveRoom()">${guest ? '離開房間' : '關閉房間'}</button>` : ''}
                    ${guest ? '' : '<button type="button" class="court-btn court-btn--primary vb-start" onclick="vbStart()"><i class="fas fa-play"></i> 開始</button>'}
                </div>
                ${vb.role === 'host' ? '<p class="vb-help">玩的時候這個分頁要開著：遊戲在你的瀏覽器上跑，隊友看到的是你這邊的畫面。</p>' : ''}
            </section>
        </div>`;
}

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
    vb.s = vbNewGame({ mode: L.mode, target: L.target, level: L.level, players });
    vb.paused = false;
    vb.acc = 0;
    vbShowStage();
    vbSound('whistle');
    if (vb.role === 'host') vbNetSchedule();
}

function vbPlayer(h, index) {
    return {
        id: h.id, side: h.side, ctrl: h.ctrl, user: h.user || '', name: h.name || vbName(h.user), num: index + 1,
        x: 0, y: VB.GROUND_Y, vx: 0, vy: 0, onGround: true, swing: 0, cool: 0, face: vbDir(h.side),
        jcSeen: null, hcSeen: null, walk: 0, ai: { t: 0, target: 0, mode: 'idle', key: -1, wantSpike: false, spikeT: 0 },
    };
}

function vbNewGame(cfg) {
    const s = {
        mode: cfg.mode, target: cfg.target, level: cfg.level, t: 0, phase: 'serve', phaseT: 0,
        players: cfg.players, ball: { x: 0, y: 0, vx: 0, vy: 0, spin: 0 }, score: [0, 0], touches: [0, 0],
        lastTeam: -1, lastToucher: null, lastKind: '', rally: [], touchSeq: 0, servingTeam: 0, serverIdx: [0, 0],
        pops: [], popId: 0, events: [], eventId: 0, msg: null, shake: 0, winner: -1,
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
    s.ball.vx = 0; s.ball.vy = 0;
    vbHoldBall(s);
}

function vbHoldBall(s) {
    const server = vbServer(s);
    if (server) {
        s.ball.x = server.x + vbDir(server.side) * 14;
        s.ball.y = server.y - VB.P_R - 30 + Math.sin(s.t * 5) * 3;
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
        } else if (ready && (server.trigger || (server.ctrl === 'cpu' && s.phaseT > 1.0) || s.phaseT > 6)) {
            vbServe(s, server);
        }
        s.players.forEach((p) => { p.trigger = false; });
        return;
    }
    vbStepBall(s, dt);
    if (s.phase === 'point' && s.phaseT > (s.coop ? 1.0 : 1.6)) vbNextRally(s);
}

function vbStepPlayers(s, dt, frozenServe) {
    const server = s.phase === 'serve' ? vbServer(s) : null;
    s.players.forEach((p) => {
        const c = vbControl(s, p, dt);
        p.trigger = c.jump || c.hit;
        p.cool = Math.max(0, p.cool - dt);
        p.swing = Math.max(0, p.swing - dt);
        if (c.hit) p.swing = 0.3;
        if (c.hold && !p.onGround) p.swing = Math.max(p.swing, 0.06);
        if (p === server || s.phase === 'over') { p.vx = 0; } else {
            const speed = VB.SPEED * (p.ctrl === 'cpu' ? VB_LEVELS[s.level].speed : 1);
            p.vx = ((c.r ? 1 : 0) - (c.l ? 1 : 0)) * speed;
            if ((c.jump || c.jumpHeld) && p.onGround && !frozenServe) { p.vy = -VB.JUMP; p.onGround = false; }
            if (c.jump && p.onGround && frozenServe && s.phase !== 'serve') { p.vy = -VB.JUMP * 0.7; p.onGround = false; }
        }
        p.vy += VB.G_P * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.y >= VB.GROUND_Y) { p.y = VB.GROUND_Y; p.vy = 0; p.onGround = true; }
        const min = p.side === 0 ? VB.P_R : VB.NET_X + VB.NET_HALF + VB.P_R;
        const max = p.side === 0 ? VB.NET_X - VB.NET_HALF - VB.P_R : VB.W - VB.P_R;
        p.x = vbClamp(p.x, min, max);
        if (Math.abs(p.vx) > 1 && p.onGround) p.walk += dt * 14; else p.walk *= 0.9;
        const b = s.ball;
        p.face = Math.abs(b.x - p.x) > 4 ? Math.sign(b.x - p.x) : p.face;
    });
}

function vbStepBall(s, dt) {
    const b = s.ball;
    const prevSide = vbSideOf(b.x);
    b.vy += VB.G * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.spin += (b.vx / VB.BALL_R) * dt;
    const R = VB.BALL_R;
    if (b.x < R) { b.x = R; b.vx = Math.abs(b.vx) * 0.6; }
    if (b.x > VB.W - R) { b.x = VB.W - R; b.vx = -Math.abs(b.vx) * 0.6; }
    // net: the band on top bounces up, the rest is a wall
    if (Math.abs(b.x - VB.NET_X) < VB.NET_HALF + R && b.y > VB.NET_TOP - R) {
        if (b.y < VB.NET_TOP && b.vy > 0) {
            b.vy = -Math.abs(b.vy) * 0.45;
            b.vx *= 0.7;
            b.y = VB.NET_TOP - R;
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
            const cy = p.y - 4;
            const dx = b.x - p.x;
            const dy = b.y - cy;
            if (dx * dx + dy * dy < (R + VB.P_R + 4) ** 2 && b.y < p.y + 6) {
                vbTouch(s, p);
                if (s.phase !== 'play') break;
            }
        }
    }
    if (b.y + R >= VB.FLOOR) {
        b.y = VB.FLOOR - R;
        if (s.phase === 'play') vbLanded(s, vbSideOf(b.x));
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
    for (let i = 0; i < 6; i += 1) {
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
    if (s.lastTeam !== side) { s.touches[side] = 0; s.lastToucher = null; s.rally = []; }
    const teamSize = vbTeam(s, side).length;
    if (teamSize > 1 && s.lastToucher === p.id && s.touches[side] > 0) { vbFault(s, side, '連擊！', p); return; }
    s.touches[side] += 1;
    if (s.touches[side] > 3) { vbFault(s, side, '四次擊球！', p); return; }
    s.lastTeam = side;
    s.lastToucher = p.id;
    s.rally.push(p.id);
    s.touchSeq += 1;
    p.cool = 0.32;
    const airborne = !p.onGround && p.y < VB.GROUND_Y - 30;
    const n = s.touches[side];
    let kind;
    if (p.swing > 0 && airborne) {
        kind = 'spike';
        const tx = vbSpikeTarget(s, side);
        const speed = vbRand(700, 820);
        const vx = dir * speed;
        const t = Math.abs(tx - b.x) / speed;
        let vy = (VB.FLOOR - VB.BALL_R - b.y - 0.5 * VB.G * t * t) / t;
        const tn = Math.max(0.01, Math.abs(VB.NET_X + dir * (VB.NET_HALF + VB.BALL_R + 2) - b.x) / speed);
        const clear = VB.NET_TOP - VB.BALL_R - 6;
        if (b.y + vy * tn + 0.5 * VB.G * tn * tn > clear) vy = (clear - b.y - 0.5 * VB.G * tn * tn) / tn;
        b.vx = vx; b.vy = vy;
        p.swing = 0;
        s.shakeNext = true;
        vbPop(s, n === 1 ? '直接攻擊！' : '扣殺！！', b.x, b.y - 30, '#fde047', 1.25);
        vbEvent(s, 'spike');
    } else if (n === 1) {
        kind = 'bump';
        const v = vbLob(b.x, b.y, VB.NET_X - dir * vbRand(115, 150), vbRand(95, 130), VB.CONTACT_Y);
        b.vx = v.vx; b.vy = v.vy;
        vbPop(s, s.coop ? '接！' : '接起來！', b.x, b.y - 30, '#ffffff');
        vbEvent(s, 'hit');
    } else if (n === 2) {
        kind = 'set';
        const v = vbLob(b.x, b.y, VB.NET_X - dir * vbRand(62, 82), vbRand(135, 160), VB.SPIKE_Y);
        b.vx = v.vx; b.vy = v.vy;
        vbPop(s, '舉！', b.x, b.y - 30, '#bfdbfe');
        vbEvent(s, 'set');
    } else {
        kind = 'free';
        const v = vbOver(b.x, b.y, s.coop ? vbSpikeTarget(s, side) : VB.NET_X + dir * vbRand(190, 330), vbRand(110, 150));
        b.vx = v.vx; b.vy = v.vy;
        vbPop(s, '送過去', b.x, b.y - 30, '#e2e8f0');
        vbEvent(s, 'hit');
    }
    s.lastKind = kind;
    b.spin += dir * 2;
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

function vbPoint(s, winner, text) {
    s.phase = 'point';
    s.phaseT = 0;
    s.score[winner] += 1;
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

function vbServe(s, server) {
    const dir = vbDir(server.side);
    const v = vbOver(s.ball.x, s.ball.y, VB.NET_X + dir * vbRand(150, 390), vbRand(70, 130));
    s.ball.vx = v.vx;
    s.ball.vy = v.vy;
    s.phase = 'play';
    s.phaseT = 0;
    s.lastTeam = server.side;
    s.lastToucher = server.id;
    s.touches = [0, 0];
    s.touches[server.side] = 1;
    s.rally = [];
    s.touchSeq += 1;
    s.lastKind = 'serve';
    server.cool = 0.5;
    vbEvent(s, 'hit');
}

// --- 合作挑戰 ----------------------------------------------------------------------------

function vbMachineServe(s) {
    const elapsed = VB_COOP_SECONDS - s.coop.time;
    const hard = vbClamp(elapsed / VB_COOP_SECONDS, 0, 1);
    const tx = vbRand(80, 420);
    const v = Math.random() < 0.2 + hard * 0.35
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
    let x;
    for (let i = 0; i < 12; i += 1) {
        x = vbRand(VB.NET_X + 70, VB.W - 60);
        if (c.orders.every((o) => Math.abs(o.x - x) > 120)) break;
    }
    const ttl = vbRand(19, 25);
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
    const n = Math.max(1, s.players.length);
    const scale = n === 1 ? 0.75 : 1;
    const score = s.coop.score;
    return score >= 1400 * scale ? 3 : score >= 800 * scale ? 2 : score >= 350 * scale ? 1 : 0;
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
        l: parts.some((p) => p.l), r: parts.some((p) => p.r), j: parts.some((p) => p.j), h: parts.some((p) => p.h),
        jc: parts.reduce((a, p) => a + p.jc, 0), hc: parts.reduce((a, p) => a + p.hc, 0),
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
    if (p.jcSeen === null) { p.jcSeen = jc; p.hcSeen = hc; }
    const jump = jc > p.jcSeen;
    const hit = hc > p.hcSeen;
    p.jcSeen = jc;
    p.hcSeen = hc;
    return { l: !!keys.l, r: !!keys.r, jump, jumpHeld: !!keys.j, hit, hold: !!keys.h };
}

// Where will the ball be when it comes down to height y?
function vbPredict(b, levelY, maxT = 3) {
    let { x, y, vx, vy } = b;
    let t = 0;
    const dt = 1 / 60;
    const R = VB.BALL_R;
    while (t < maxT) {
        vy += VB.G * dt; x += vx * dt; y += vy * dt; t += dt;
        if (x < R) { x = R; vx = Math.abs(vx) * 0.6; }
        if (x > VB.W - R) { x = VB.W - R; vx = -Math.abs(vx) * 0.6; }
        if (Math.abs(x - VB.NET_X) < VB.NET_HALF + R && y > VB.NET_TOP) { vx = -vx * 0.35; x = x < VB.NET_X ? VB.NET_X - VB.NET_HALF - R : VB.NET_X + VB.NET_HALF + R; }
        if (vy > 0 && y >= levelY) return { x, y, t };
    }
    return { x, y, t };
}

function vbAI(s, p, dt) {
    const out = { l: false, r: false, jump: false, jumpHeld: false, hit: false, hold: false };
    const lv = VB_LEVELS[s.level];
    const ai = p.ai;
    const dir = vbDir(p.side);
    const home = vbHome(s, p);
    if (s.phase === 'serve') {
        if (vbServer(s) === p) return out;
        ai.target = home;
    } else if (s.phase !== 'play') {
        ai.target = home;
        ai.mode = 'idle';
    } else {
        ai.t -= dt;
        if (ai.t <= 0) {
            ai.t = lv.react * vbRand(0.7, 1.3);
            const b = s.ball;
            const mine = vbSideOf(b.x) === p.side;
            const coming = mine || (dir === 1 ? b.vx < 0 : b.vx > 0);
            const pred = coming ? vbPredict(b, VB.CONTACT_Y) : null;
            if (!pred || vbSideOf(pred.x) !== p.side) {
                ai.mode = 'idle';
                ai.target = home;
            } else {
                const ours = s.lastTeam === p.side && vbSideOf(b.x) === p.side;
                const touches = ours ? s.touches[p.side] : 0;
                const blocked = ours ? s.lastToucher : null;
                const team = vbTeam(s, p.side).filter((q) => q.id !== blocked);
                const responder = team.reduce((best, q) => (Math.abs(q.x - pred.x) < Math.abs(best.x - pred.x) ? q : best), team[0] || p);
                if (ai.key !== s.touchSeq) {
                    ai.key = s.touchSeq;
                    const miss = s.lastTeam !== p.side && s.lastKind === 'spike' ? Math.random() > lv.dig : Math.random() < lv.shank;
                    ai.err = miss ? (Math.random() < 0.5 ? -1 : 1) * vbRand(55, 95) : vbRand(-lv.noise, lv.noise);
                    ai.wantSpike = Math.random() < lv.attack;
                }
                if (responder === p) {
                    ai.mode = 'receive';
                    ai.target = pred.x - dir * 8 + ai.err;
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
                } else {
                    ai.mode = 'support';
                    ai.target = touches >= 1 ? VB.NET_X - dir * 105 : home;
                }
            }
        }
    }
    const dx = ai.target - p.x;
    if (dx > 7) out.r = true; else if (dx < -7) out.l = true;
    if (ai.mode === 'spike' && s.phase === 'play') {
        const left = ai.spikeT - s.t;
        if (p.onGround && left < 0.36 && left > 0.12 && Math.abs(dx) < 60) out.jump = true;
        const b = s.ball;
        if (!p.onGround && Math.hypot(b.x - p.x, b.y - p.y) < 95) { out.hit = true; ai.mode = 'idle'; }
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
        <button type="button" class="court-btn court-btn--sm court-btn--ghost" onclick="vbFullscreen()" aria-label="全螢幕"><i class="fas fa-expand"></i></button>`;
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
    else el.requestFullscreen?.().catch(() => {});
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
    if (view) vbDraw(view, dt);
    vb.raf = requestAnimationFrame(vbFrame);
}

function vbAdvance(dt) {
    const s = vb.s;
    const before = s.phase;
    vb.acc += dt;
    let steps = 0;
    while (vb.acc >= VB.STEP && steps < 8) { vbStep(s, VB.STEP); vb.acc -= VB.STEP; steps += 1; }
    if (steps === 8) vb.acc = 0;
    if (before !== s.phase && (s.phase === 'over' || before === 'over')) vbRenderStageButtons();
    vbPlayEvents(s.events);
    s.pops = s.pops.filter((p) => s.t - p.t0 < 1.4);
}

function vbPop(s, text, x, y, color, scale = 1, kind = 'text') {
    s.pops.push({ id: ++s.popId, text, x, y, color, scale, kind, t0: s.t });
}

function vbEvent(s, kind) {
    s.events.push({ id: ++s.eventId, kind });
    if (s.events.length > 12) s.events.shift();
}

function vbPlayEvents(events) {
    (events || []).forEach((e) => {
        if (e.id > vb.lastEvent) { vb.lastEvent = e.id; vbSound(e.kind); }
    });
}

function vbBallPath() {
    if (!vb.ballPath) {
        const panels = [
            ['M0 0Q-0.508 -0.356 0 -1A1 1 0 0 1 0.866 0.5Q0.562 -0.262 0 0Z', '#ffd94a'],
            ['M0 0Q0.562 -0.262 0.866 0.5A1 1 0 0 1 -0.866 0.5Q-0.054 0.618 0 0Z', '#2563c9'],
            ['M0 0Q-0.054 0.618 -0.866 0.5A1 1 0 0 1 0 -1Q-0.508 -0.356 0 0Z', '#fbfaf5'],
        ].map(([d, color]) => [new Path2D(d), color]);
        vb.ballPath = { panels, seam: new Path2D('M0.616 -0.788Q0.395 -0.144 0.51 0.206M0.375 0.927Q-0.073 0.414 -0.433 0.339M-0.99 -0.139Q-0.322 -0.27 -0.077 -0.545') };
    }
    return vb.ballPath;
}

function vbBackground() {
    if (vb.bg) return vb.bg;
    const c = document.createElement('canvas');
    c.width = VB.W; c.height = VB.H;
    const g = c.getContext('2d');
    const wall = g.createLinearGradient(0, 0, 0, VB.FLOOR);
    wall.addColorStop(0, '#1e2a4a'); wall.addColorStop(1, '#33406a');
    g.fillStyle = wall; g.fillRect(0, 0, VB.W, VB.FLOOR);
    // lights
    for (let i = 0; i < 6; i += 1) {
        const x = 80 + i * 160;
        const glow = g.createRadialGradient(x, 10, 2, x, 10, 120);
        glow.addColorStop(0, 'rgba(255,248,220,0.55)'); glow.addColorStop(1, 'rgba(255,248,220,0)');
        g.fillStyle = glow; g.fillRect(x - 120, 0, 240, 130);
        g.fillStyle = '#fff8dc'; g.fillRect(x - 22, 4, 44, 6);
    }
    // bleachers
    g.fillStyle = 'rgba(255,255,255,0.05)';
    for (let r = 0; r < 4; r += 1) g.fillRect(0, 300 + r * 34, VB.W, 14);
    // banner
    g.fillStyle = 'rgba(240,90,40,0.85)';
    g.beginPath(); g.roundRect(VB.W / 2 - 170, 70, 340, 46, 10); g.fill();
    g.fillStyle = '#fff'; g.font = '700 24px "Noto Serif TC", serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('台大電機女排　排球派對', VB.W / 2, 94);
    // floor
    const floor = g.createLinearGradient(0, VB.FLOOR, 0, VB.H);
    floor.addColorStop(0, '#e9c48b'); floor.addColorStop(1, '#c99a5b');
    g.fillStyle = floor; g.fillRect(0, VB.FLOOR, VB.W, VB.H - VB.FLOOR);
    g.strokeStyle = 'rgba(120,72,24,0.18)'; g.lineWidth = 1;
    for (let y = VB.FLOOR + 12; y < VB.H; y += 14) { g.beginPath(); g.moveTo(0, y); g.lineTo(VB.W, y); g.stroke(); }
    g.fillStyle = '#f97316'; g.globalAlpha = 0.35; g.fillRect(30, VB.FLOOR, VB.W - 60, 5); g.globalAlpha = 1;
    g.fillStyle = '#ffffff';
    [30, VB.W - 34, VB.NET_X - 152, VB.NET_X + 148].forEach((x) => g.fillRect(x, VB.FLOOR, 4, 6));
    vb.bg = c;
    return c;
}

function vbDraw(s, dt) {
    const canvas = document.getElementById('game-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const scale = canvas.width / VB.W;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const shake = s.shake > 0 ? s.shake * 22 : 0;
    ctx.save();
    if (shake) ctx.translate(vbRand(-shake, shake), vbRand(-shake, shake));
    ctx.drawImage(vbBackground(), 0, 0);
    if (s.coop) vbDrawOrders(ctx, s);
    if (s.coop) vbDrawMachine(ctx, s);
    vbDrawNet(ctx);
    const meId = vb.role === 'guest' ? `u:${vbMe()}` : `u:${vb.lobby?.host || vbMe()}`;
    (s.players || []).forEach((p) => vbDrawPlayer(ctx, p, s, p.id === meId));
    vbDrawBall(ctx, s.ball, s);
    vbDrawPops(ctx, s);
    ctx.restore();
    vbDrawHud(ctx, s);
}

function vbDrawNet(ctx) {
    const x = VB.NET_X;
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(x - 3, VB.NET_TOP - 18, 6, VB.FLOOR - VB.NET_TOP + 18);
    ctx.fillStyle = 'rgba(15,23,42,0.35)';
    ctx.fillRect(x - VB.NET_HALF, VB.NET_TOP, VB.NET_HALF * 2, 110);
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 1;
    for (let y = VB.NET_TOP + 10; y < VB.NET_TOP + 110; y += 10) { ctx.beginPath(); ctx.moveTo(x - VB.NET_HALF, y); ctx.lineTo(x + VB.NET_HALF, y); ctx.stroke(); }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x - VB.NET_HALF - 1, VB.NET_TOP - 4, VB.NET_HALF * 2 + 2, 7);
    ctx.fillStyle = '#ef4444';
    for (let i = 0; i < 4; i += 1) ctx.fillRect(x - 1.5, VB.NET_TOP - 60 + i * 14, 3, 7);
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 4; i += 1) ctx.fillRect(x - 1.5, VB.NET_TOP - 53 + i * 14, 3, 7);
}

function vbDrawPlayer(ctx, p, s, isMe) {
    const team = VB_TEAMS[p.side];
    const air = Math.max(0, VB.GROUND_Y - p.y);
    // shadow
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.beginPath(); ctx.ellipse(p.x, VB.FLOOR + 4, VB.P_R * (1 - air / 400), 6, 0, 0, Math.PI * 2); ctx.fill();
    // legs
    const swing = Math.sin(p.walk || 0) * 6;
    ctx.strokeStyle = '#3b2a20'; ctx.lineWidth = 8; ctx.lineCap = 'round';
    const legY = p.y + VB.P_R - 6;
    const tuck = p.onGround === false || air > 4 ? 6 : 0;
    ctx.beginPath(); ctx.moveTo(p.x - 9, legY); ctx.lineTo(p.x - 10 + swing, legY + VB.P_LEG + 4 - tuck); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(p.x + 9, legY); ctx.lineTo(p.x + 10 - swing, legY + VB.P_LEG + 4 - tuck); ctx.stroke();
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 9;
    ctx.beginPath(); ctx.moveTo(p.x - 10 + swing - 3, legY + VB.P_LEG + 5 - tuck); ctx.lineTo(p.x - 10 + swing + 4, legY + VB.P_LEG + 5 - tuck); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(p.x + 10 - swing - 4, legY + VB.P_LEG + 5 - tuck); ctx.lineTo(p.x + 10 - swing + 3, legY + VB.P_LEG + 5 - tuck); ctx.stroke();
    // arm (raised when swinging)
    const face = p.face || vbDir(p.side);
    if (p.swing > 0 || p.sw) {
        ctx.strokeStyle = '#f2c9a0'; ctx.lineWidth = 9;
        ctx.beginPath(); ctx.moveTo(p.x + face * 12, p.y - 8); ctx.lineTo(p.x + face * 30, p.y - 44); ctx.stroke();
    }
    // body
    const body = ctx.createRadialGradient(p.x - 8, p.y - 10, 4, p.x, p.y, VB.P_R);
    body.addColorStop(0, team.light); body.addColorStop(1, team.color);
    ctx.fillStyle = body;
    ctx.beginPath(); ctx.arc(p.x, p.y, VB.P_R, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = team.dark; ctx.lineWidth = 2; ctx.stroke();
    // headband
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(p.x, p.y, VB.P_R - 3, Math.PI * 1.12, Math.PI * 1.88); ctx.stroke();
    // face: eyes look at the ball
    const b = s.ball;
    const ang = Math.atan2(b.y - p.y, b.x - p.x);
    [-1, 1].forEach((k) => {
        const ex = p.x + face * 7 + k * 8;
        const ey = p.y - 6;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.ellipse(ex, ey, 5, 6, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#1f2937';
        ctx.beginPath(); ctx.arc(ex + Math.cos(ang) * 2.2, ey + Math.sin(ang) * 2.4, 2.6, 0, Math.PI * 2); ctx.fill();
    });
    ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.font = '800 13px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(p.num || ''), p.x, p.y + 12);
    // name tag
    const label = p.name || '';
    ctx.font = '700 12px system-ui, sans-serif';
    const w = Math.min(120, ctx.measureText(label).width + 14);
    const ty = p.y - VB.P_R - 20;
    ctx.fillStyle = 'rgba(15,23,42,0.72)';
    ctx.beginPath(); ctx.roundRect(p.x - w / 2, ty - 10, w, 19, 9); ctx.fill();
    ctx.strokeStyle = VB_TAG_COLORS[p.ctrl] || '#94a3b8'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label.length > 9 ? `${label.slice(0, 8)}…` : label, p.x, ty);
    if (isMe) {
        ctx.fillStyle = '#fde047';
        ctx.beginPath(); ctx.moveTo(p.x - 6, ty - 18); ctx.lineTo(p.x + 6, ty - 18); ctx.lineTo(p.x, ty - 11); ctx.closePath(); ctx.fill();
    }
}

function vbDrawBall(ctx, b, s) {
    const R = VB.BALL_R;
    const h = Math.max(0, VB.FLOOR - b.y);
    ctx.fillStyle = `rgba(0,0,0,${0.25 - Math.min(0.17, h / 1600)})`;
    ctx.beginPath(); ctx.ellipse(b.x, VB.FLOOR + 3, R * (1 - Math.min(0.55, h / 700)), 4, 0, 0, Math.PI * 2); ctx.fill();
    const speed = Math.hypot(b.vx, b.vy);
    if (speed > 620) {
        ctx.strokeStyle = 'rgba(253,224,71,0.45)'; ctx.lineWidth = R * 1.2; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x - b.vx * 0.05, b.y - b.vy * 0.05); ctx.stroke();
    }
    const art = vbBallPath();
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.spin || 0);
    ctx.scale(R, R);
    art.panels.forEach(([path, color]) => { ctx.fillStyle = color; ctx.fill(path); });
    ctx.lineWidth = 0.1; ctx.strokeStyle = '#1d3f7a';
    art.panels.forEach(([path]) => ctx.stroke(path));
    ctx.lineWidth = 0.075; ctx.stroke(art.seam);
    ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.lineWidth = 0.12; ctx.stroke();
    ctx.restore();
    if (s.phase === 'serve' && !s.coop) {
        ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.font = '700 13px system-ui, sans-serif'; ctx.textAlign = 'center';
        const server = (s.players || []).find((p) => p.id === s.serverId) || (s.serverIdx ? vbServer(s) : null);
        if (server && server.ctrl !== 'cpu') ctx.fillText('按 扣 / 跳 發球', b.x, b.y - 30);
    }
}

function vbDrawPops(ctx, s) {
    (s.pops || []).forEach((p) => {
        const age = s.t - p.t0;
        if (age < 0 || age > 1.4) return;
        if (p.kind === 'ring') {
            ctx.strokeStyle = `rgba(255,255,255,${0.7 * (1 - age / 0.6)})`;
            ctx.lineWidth = 3;
            if (age < 0.6) { ctx.beginPath(); ctx.ellipse(p.x, p.y, 10 + age * 90, 4 + age * 14, 0, 0, Math.PI * 2); ctx.stroke(); }
            return;
        }
        const a = 1 - Math.max(0, (age - 0.8) / 0.6);
        ctx.globalAlpha = a;
        ctx.font = `900 ${Math.round(20 * (p.scale || 1) * (age < 0.12 ? 0.6 + age * 3.4 : 1))}px system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(15,23,42,0.8)';
        ctx.strokeText(p.text, p.x, p.y - age * 40);
        ctx.fillStyle = p.color || '#fff';
        ctx.fillText(p.text, p.x, p.y - age * 40);
        ctx.globalAlpha = 1;
    });
}

function vbDrawMachine(ctx) {
    const x = VB.W - 70;
    ctx.fillStyle = '#475569';
    ctx.beginPath(); ctx.roundRect(x - 34, 262, 68, 80, 12); ctx.fill();
    ctx.fillStyle = '#334155'; ctx.fillRect(x - 6, 342, 12, VB.FLOOR - 342);
    ctx.fillStyle = '#1e293b'; ctx.beginPath(); ctx.arc(x - 20, 252, 18, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#e2e8f0'; ctx.font = '700 12px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('發球機', x, 312);
}

function vbDrawOrders(ctx, s) {
    (s.coop?.orders || []).forEach((o) => {
        const kind = VB_ORDER_KINDS[o.kind];
        const frac = vbClamp(o.ttl / o.max, 0, 1);
        const urgent = frac < 0.3 && Math.sin(s.t * 14) > 0;
        ctx.fillStyle = `${kind.color}${urgent ? '66' : '40'}`;
        ctx.fillRect(o.x - o.w / 2, VB.FLOOR - 70, o.w, 70);
        ctx.fillStyle = kind.color;
        ctx.fillRect(o.x - o.w / 2, VB.FLOOR - 4, o.w, 8);
        const cy = VB.FLOOR - 96;
        ctx.fillStyle = 'rgba(15,23,42,0.78)';
        ctx.beginPath(); ctx.arc(o.x, cy, 22, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = kind.color; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(o.x, cy, 22, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac); ctx.stroke();
        ctx.font = '20px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(kind.icon, o.x, cy + 1);
        ctx.font = '800 12px system-ui, sans-serif'; ctx.fillStyle = '#fff';
        ctx.fillText(kind.label, o.x, cy + 34);
    });
}

function vbDrawHud(ctx, s) {
    ctx.textBaseline = 'middle';
    if (s.coop) {
        const c = s.coop;
        ctx.fillStyle = 'rgba(15,23,42,0.72)';
        ctx.beginPath(); ctx.roundRect(VB.W / 2 - 150, 10, 300, 48, 14); ctx.fill();
        ctx.textAlign = 'center'; ctx.fillStyle = '#fde047'; ctx.font = '900 26px system-ui, sans-serif';
        ctx.fillText(String(c.score), VB.W / 2, 34);
        ctx.font = '700 15px system-ui, sans-serif'; ctx.fillStyle = c.time < 15 && Math.sin(s.t * 8) > 0 ? '#fca5a5' : '#fff';
        const sec = Math.max(0, Math.ceil(c.time));
        ctx.textAlign = 'left'; ctx.fillText(`⏱ ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`, VB.W / 2 - 136, 34);
        ctx.textAlign = 'right'; ctx.fillStyle = '#fff';
        ctx.fillText(c.streak >= 2 ? `🔥×${(1 + Math.min(c.streak, 4) * 0.25)}` : `完成 ${c.done}`, VB.W / 2 + 136, 34);
    } else {
        ctx.fillStyle = 'rgba(15,23,42,0.72)';
        ctx.beginPath(); ctx.roundRect(VB.W / 2 - 130, 10, 260, 50, 14); ctx.fill();
        [0, 1].forEach((side) => {
            const x = VB.W / 2 + (side === 0 ? -62 : 62);
            ctx.fillStyle = VB_TEAMS[side].light; ctx.font = '900 30px system-ui, sans-serif'; ctx.textAlign = 'center';
            ctx.fillText(String(s.score?.[side] ?? 0), x, 34);
            for (let i = 0; i < 3; i += 1) {
                ctx.fillStyle = i < (s.touches?.[side] || 0) && s.lastTeam === side ? '#fde047' : 'rgba(255,255,255,0.25)';
                ctx.beginPath(); ctx.arc(x - 12 + i * 12, 54, 3.5, 0, Math.PI * 2); ctx.fill();
            }
            if (s.servingTeam === side) { ctx.font = '13px system-ui'; ctx.fillText('🏐', x + (side === 0 ? -40 : 40), 34); }
        });
        ctx.fillStyle = '#94a3b8'; ctx.font = '700 13px system-ui, sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(`到 ${s.target}`, VB.W / 2, 34);
    }
    if (s.msg) {
        const age = s.t - s.msg.t;
        const big = s.msg.big;
        const pop = age < 0.15 ? 0.6 + age / 0.15 * 0.4 : 1;
        ctx.save();
        ctx.translate(VB.W / 2, big ? 200 : 150);
        ctx.scale(pop, pop);
        ctx.font = `900 ${big ? 54 : 38}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 8; ctx.strokeStyle = 'rgba(15,23,42,0.85)';
        ctx.strokeText(s.msg.text, 0, 0);
        ctx.fillStyle = s.msg.color || '#fff';
        ctx.fillText(s.msg.text, 0, 0);
        ctx.restore();
        if (big && s.coop) {
            ctx.font = '700 20px system-ui, sans-serif'; ctx.fillStyle = '#fff'; ctx.textAlign = 'center';
            ctx.fillText(`得分 ${s.coop.score}・完成 ${s.coop.done} 張訂單`, VB.W / 2, 250);
        }
    }
    if (vb.paused && vb.role !== 'guest') vbOverlayText(ctx, '暫停中');
    if (vb.role === 'guest' && s.paused) vbOverlayText(ctx, '房主暫停了');
}

function vbOverlayText(ctx, text) {
    ctx.fillStyle = 'rgba(15,23,42,0.45)';
    ctx.fillRect(0, 0, VB.W, VB.H);
    ctx.fillStyle = '#fff'; ctx.font = '900 40px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(text, VB.W / 2, VB.H / 2);
}

// --- sound ------------------------------------------------------------------------------

function vbSound(kind) {
    if (!vb.sound) return;
    try {
        vb.audio = vb.audio || new (window.AudioContext || window.webkitAudioContext)();
        const ctx = vb.audio;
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
    KeyA: ['kb1', 'l'], KeyD: ['kb1', 'r'], KeyW: ['kb1', 'j'], KeyS: ['kb1', 'h'],
    ArrowLeft: ['kb2', 'l'], ArrowRight: ['kb2', 'r'], ArrowUp: ['kb2', 'j'], ArrowDown: ['kb2', 'h'],
};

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
        if (down && !keys[map[1]]) {
            if (map[1] === 'j') keys.jc += 1;
            if (map[1] === 'h') keys.hc += 1;
        }
        keys[map[1]] = down;
    };
    document.addEventListener('keydown', onKey(true));
    document.addEventListener('keyup', onKey(false));
    window.addEventListener('blur', () => { Object.values(vb.keys).forEach((k) => { k.l = k.r = k.j = k.h = false; }); });
    window.addEventListener('resize', vbResize);
    document.addEventListener('fullscreenchange', () => setTimeout(vbResize, 50));
    document.querySelectorAll('[data-vb-touch]').forEach((btn) => {
        const key = btn.dataset.vbTouch;
        const press = (down) => (event) => {
            event.preventDefault();
            const keys = vb.keys.touch;
            if (down && !keys[key]) {
                if (key === 'j') keys.jc += 1;
                if (key === 'h') keys.hc += 1;
            }
            keys[key] = down;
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
        serverId: vbServer(s)?.id || null,
        ball: { x: r(s.ball.x), y: r(s.ball.y), vx: r(s.ball.vx), vy: r(s.ball.vy), spin: r(s.ball.spin) },
        players: s.players.map((p) => ({ id: p.id, side: p.side, ctrl: p.ctrl, user: p.user, name: p.name, num: p.num,
            x: r(p.x), y: r(p.y), vx: r(p.vx), vy: r(p.vy), onGround: p.onGround, face: p.face, sw: p.swing > 0, walk: r(p.walk) })),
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

async function vbJoinRoom(roomId) {
    try {
        if (vb.role === 'host') await vbLeaveRoom(true);
        const room = await apiJson(`/api/game/rooms/${roomId}/join`, { method: 'POST' });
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
            <button type="button" class="court-btn court-btn--sm court-btn--primary" onclick="vbJoinRoom('${escapeHtml(invite.room)}')">加入</button>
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
