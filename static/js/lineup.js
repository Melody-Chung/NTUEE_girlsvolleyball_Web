// 排隊形: a volleyball lineup board. Drag the six players and the ball, draw lines / arrows,
// and split a play into steps that can be played back while explaining it.
// Court coordinates are metres: x 0..9 across, y 0..18 net-to-net (our side y 9..18, net at y 9).
// Anyone on the team can use the board (the working copy stays on this device); saving to the
// team's list is captain-only.

const LU_DRAFT_KEY = 'vbt_lineup_draft';
const LU_ROLES = [
    { key: 'S', label: '舉球', short: '舉', color: '#257de0', ink: '#fff' },
    { key: 'OH', label: '大砲', short: '砲', color: '#ec4647', ink: '#fff' },
    { key: 'MB', label: '攔中', short: '攔', color: '#008a17', ink: '#fff' },
    { key: 'OP', label: '對角', short: '對', color: '#00b894', ink: '#10231d' },
    { key: 'BK', label: '背', short: '背', color: '#c2349b', ink: '#fff' },
    { key: 'L', label: '自由', short: '自', color: '#f2a600', ink: '#2a1d00' },
    { key: '', label: '未定', short: '?', color: '#8a8f98', ink: '#fff' },
];
const LU_PENS = ['#1f2a44', '#d1343a', '#1d63c9'];
// base positions (zones 1..6) on our side, seen from behind our baseline
const LU_SLOT_POS = { 1: [7.5, 15.6], 2: [7.5, 10.8], 3: [4.5, 10.8], 4: [1.5, 10.8], 5: [1.5, 15.6], 6: [4.5, 15.6] };
const LU_VIEW = { full: [-1.5, -1.5, 12, 21], half: [-1.5, 7.2, 12, 12.3] };
const LU_MAX_PLAYERS = 14;

const luState = {
    lineups: [], members: [], id: null, name: '', data: null, step: 0,
    tool: 'move', pen: LU_PENS[0], selected: null, dirty: false, playTimer: 0, saveTimer: 0,
};

function luRole(key) {
    return LU_ROLES.find((r) => r.key === (key || '')) || LU_ROLES[LU_ROLES.length - 1];
}

function luId() {
    return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function luBenchPos(index) {
    return [0.6 + (index % 7) * 1.3, 18.9 + Math.floor(index / 7) * 1.2];
}

function luDefaultData() {
    const roles = { 1: 'S', 2: 'OH', 3: 'MB', 4: 'OP', 5: 'OH', 6: 'MB' };
    const players = [1, 2, 3, 4, 5, 6].map((slot) => ({ id: luId(), name: '', role: roles[slot], slot }));
    const pos = Object.fromEntries(players.map((p) => [p.id, [...LU_SLOT_POS[p.slot]]]));
    const opp = [1, 2, 3, 4, 5, 6].map((slot) => [9 - LU_SLOT_POS[slot][0], 18 - LU_SLOT_POS[slot][1]]);
    return { court: 'half', showOpp: false, players, frames: [{ pos, opp, ball: [7.5, 17.6], strokes: [], note: '' }] };
}

function luFrame() {
    return luState.data.frames[luState.step];
}

function luPlayerPos(frame, player, index) {
    return frame.pos?.[player.id] || (player.slot ? [...LU_SLOT_POS[player.slot]] : luBenchPos(index));
}

// --- load / draft ------------------------------------------------------------------

async function loadLineupBoard() {
    const root = document.getElementById('lineup-root');
    if (!root) return;
    if (!luState.data) {
        try {
            const draft = JSON.parse(localStorage.getItem(LU_DRAFT_KEY) || 'null');
            if (draft?.data?.frames?.length) Object.assign(luState, { id: draft.id || null, name: draft.name || '', data: draft.data, dirty: !!draft.dirty });
        } catch (error) { /* broken draft: start fresh */ }
        if (!luState.data) luState.data = luDefaultData();
    }
    luRender();
    const [lineups, members] = await Promise.all([
        apiJson('/api/lineups').catch(() => []),
        apiJson('/api/lineups/members').catch(() => []),
    ]);
    luState.lineups = lineups;
    luState.members = members;
    luRender();
}

function luChanged() {
    luState.dirty = true;
    const status = document.getElementById('lu-status');
    if (status) status.textContent = luStatusText();
    clearTimeout(luState.saveTimer);
    luState.saveTimer = setTimeout(luSaveDraft, 250);
}

function luSaveDraft() {
    try {
        localStorage.setItem(LU_DRAFT_KEY, JSON.stringify({ id: luState.id, name: luState.name, data: luState.data, dirty: luState.dirty }));
    } catch (error) { /* storage full: keep going */ }
}

// --- render ------------------------------------------------------------------------

function luRender() {
    const root = document.getElementById('lineup-root');
    if (!root || !luState.data) return;
    luState.step = Math.min(luState.step, luState.data.frames.length - 1);
    root.innerHTML = `
        ${luTopBar()}
        <div class="lu-grid">
            <div class="lu-main card">
                ${luTools()}
                <div class="lu-board-wrap">${luBoardSvg()}</div>
                <div class="lu-picked">${luPicked()}</div>
            </div>
            <aside class="lu-side">
                <div class="card lu-card">${luSteps()}</div>
                <div class="card lu-card">${luPanel()}</div>
            </aside>
        </div>`;
    luBindBoard();
}

function luStatusText() {
    const saved = luState.lineups.find((l) => l.id === luState.id);
    if (!isCaptainRole()) return luState.dirty ? '你的修改只留在這台裝置' : '';
    if (!saved) return '草稿，還沒存到隊上';
    return luState.dirty ? '有還沒儲存的修改' : '已儲存';
}

function luTopBar() {
    const captain = isCaptainRole();
    const saved = luState.lineups.find((l) => l.id === luState.id);
    const close = "this.closest('details').open = false;";
    return `
        <div class="page-tools lu-bar">
            <details class="ui-pop lu-open">
                <summary class="lu-open__name"><strong>${escapeHtml(luState.name || '新的隊形')}</strong><i class="fas fa-chevron-down"></i></summary>
                <div class="ui-pop__panel ui-pop__panel--menu">
                    ${luState.lineups.map((l) => `<button type="button" onclick="${close} luOpen(${l.id})"><i class="fas fa-${l.id === luState.id ? 'check' : 'users'}"></i><span>${escapeHtml(l.name)}</span></button>`).join('') || '<p class="ui-pop__note">隊上還沒有存好的隊形</p>'}
                    <button type="button" class="ui-pop__sep" onclick="${close} luNew()"><i class="fas fa-plus"></i><span>新的隊形</span></button>
                </div>
            </details>
            <span class="lu-status" id="lu-status">${luStatusText()}</span>
            ${captain ? `<div class="page-tools__end">
                <button type="button" class="court-btn court-btn--primary" onclick="luSave(false)">${saved ? '儲存' : '存到隊上'}</button>
                ${saved ? `<details class="ui-pop">
                    <summary class="court-btn court-btn--icon" aria-label="更多" title="更多"><i class="fas fa-ellipsis-h"></i></summary>
                    <div class="ui-pop__panel ui-pop__panel--menu">
                        <button type="button" onclick="${close} luRename()"><i class="fas fa-pen"></i><span>改名字</span></button>
                        <button type="button" onclick="${close} luSave(true)"><i class="far fa-copy"></i><span>另存一份</span></button>
                        <button type="button" class="is-danger" onclick="${close} luDelete()"><i class="far fa-trash-alt"></i><span>刪除隊形</span></button>
                    </div>
                </details>` : ''}
            </div>` : ''}
        </div>`;
}

function luTools() {
    const d = luState.data;
    const seg = (items, current, fn, label) => `<div class="pc-seg" role="radiogroup" aria-label="${label}">${items.map(([value, text, icon]) => `
        <button type="button" role="radio" aria-checked="${value === current}" title="${text}" class="pc-seg__btn${value === current ? ' is-active' : ''}" onclick="${fn}('${value}')">${icon ? `<i class="${icon}"></i>` : ''}<span${icon ? ' class="lu-tool-text"' : ''}>${text}</span></button>`).join('')}</div>`;
    const drawing = luState.tool !== 'move';
    const strokes = luFrame().strokes.length;
    return `
        <div class="lu-tools">
            ${seg([['move', '移動', 'far fa-hand-paper'], ['pen', '畫線', 'fas fa-pen'], ['arrow', '箭頭', 'fas fa-long-arrow-alt-up']], luState.tool, 'luSetTool', '工具')}
            ${drawing ? `<div class="lu-pens" role="radiogroup" aria-label="線條顏色">${LU_PENS.map((c, i) => `<button type="button" role="radio" aria-checked="${c === luState.pen}" class="lu-pen${c === luState.pen ? ' is-active' : ''}" style="--pen:${c}" onclick="luState.pen='${c}'; luRender()" aria-label="${['黑色', '紅色', '藍色'][i]}"></button>`).join('')}</div>` : ''}
            ${strokes ? `<button type="button" class="court-btn" onclick="luUndoStroke()">收回一條</button>${strokes > 1 ? '<button type="button" class="court-btn" onclick="luClearStrokes()">全部擦掉</button>' : ''}` : ''}
            <div class="lu-tools__end">
                <button type="button" class="court-btn" onclick="luRotate(1)" title="每個人順時針換一個位置" aria-label="輪轉"><i class="fas fa-redo"></i><span>輪轉</span></button>
                ${seg([['half', '半場'], ['full', '全場']], d.court, 'luSetCourt', '球場')}
                <details class="ui-pop">
                    <summary class="court-btn court-btn--icon" aria-label="更多" title="更多"><i class="fas fa-ellipsis-h"></i></summary>
                    <div class="ui-pop__panel ui-pop__panel--menu">
                        <button type="button" onclick="luRotate(-1)"><i class="fas fa-undo"></i><span>倒轉一個位置</span></button>
                        <button type="button" onclick="luResetPositions()"><i class="fas fa-th"></i><span>回到基本站位</span></button>
                        ${d.court === 'full' ? `<button type="button" onclick="luToggleOpp()"><i class="fas fa-${d.showOpp ? 'eye-slash' : 'eye'}"></i><span>${d.showOpp ? '隱藏對手' : '顯示對手'}</span></button>` : ''}
                    </div>
                </details>
            </div>
        </div>`;
}

// Phones: the tapped player can be changed right under the board (the list is further down).
function luPicked() {
    const player = luState.data.players.find((p) => p.id === luState.selected);
    return player ? `<ul class="lu-players">${luPlayerRow(player)}</ul>` : '';
}

function luStrokePath(stroke) {
    const pts = stroke.pts || [];
    if (pts.length < 2) return '';
    const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
    return `<path class="lu-stroke" d="${d}" stroke="${escapeHtml(stroke.color || LU_PENS[0])}" ${stroke.kind === 'arrow' ? `marker-end="url(#lu-arrow-${LU_PENS.indexOf(stroke.color) >= 0 ? LU_PENS.indexOf(stroke.color) : 0})"` : ''}/>`;
}

// A volleyball: three swirled panels (yellow / blue / white), a seam inside each.
const LU_BALL_ART = [
    ['M0 0Q-0.508 -0.356 0 -1A1 1 0 0 1 0.866 0.5Q0.562 -0.262 0 0Z', 'lu-ball__panel--a'],
    ['M0 0Q0.562 -0.262 0.866 0.5A1 1 0 0 1 -0.866 0.5Q-0.054 0.618 0 0Z', 'lu-ball__panel--b'],
    ['M0 0Q-0.054 0.618 -0.866 0.5A1 1 0 0 1 0 -1Q-0.508 -0.356 0 0Z', 'lu-ball__panel--c'],
].map(([d, cls]) => `<path class="lu-ball__panel ${cls}" d="${d}"/>`).join('')
    + '<path class="lu-ball__seam" d="M0.616 -0.788Q0.395 -0.144 0.51 0.206M0.375 0.927Q-0.073 0.414 -0.433 0.339M-0.99 -0.139Q-0.322 -0.27 -0.077 -0.545"/>'
    + '<circle class="lu-ball__rim" r="1"/>';

function luTokenSvg(player, [x, y], index) {
    const role = luRole(player.role);
    const selected = luState.selected === player.id;
    const name = (typeof displayName === 'function' ? displayName(player.name) : player.name) || '';
    return `
        <g class="lu-token${selected ? ' is-selected' : ''}" data-kind="player" data-id="${player.id}" style="transform: translate(${x}px, ${y}px)" role="button" aria-label="${escapeHtml(`${role.label} ${name}`)}">
            <circle class="lu-token__hit" r="0.95"/>
            ${selected ? '<circle class="lu-token__sel" r="0.86"/>' : ''}
            <circle class="lu-token__disc" r="0.62" fill="${role.color}"/>
            <text class="lu-token__role" y="0.2" fill="${role.ink}">${role.short}</text>
            ${name ? `<text class="lu-token__name" y="1.2">${escapeHtml(name)}</text>` : ''}
            ${player.slot && !name ? `<text class="lu-token__name lu-token__name--muted" y="1.2">${role.label}</text>` : ''}
        </g>`;
}

function luBoardSvg() {
    const d = luState.data;
    const frame = luFrame();
    const [vx, vy, vw, vh] = LU_VIEW[d.court];
    const zones = Object.entries(LU_SLOT_POS).map(([slot, [x, y]]) => `<text class="lu-zone" x="${x}" y="${y + 0.5}">${slot}</text>`).join('');
    const opp = d.court === 'full' && d.showOpp ? (frame.opp || []).map(([x, y], i) => `
        <g class="lu-token lu-token--opp" data-kind="opp" data-index="${i}" style="transform: translate(${x}px, ${y}px)">
            <circle class="lu-token__hit" r="0.95"/><circle class="lu-token__disc" r="0.55"/>
            <text class="lu-token__role" y="0.18">${i + 1}</text>
        </g>`).join('') : '';
    const [bx, by] = frame.ball || [7.5, 17.6];
    return `
        <svg class="lu-board lu-board--${d.court} lu-tool-${luState.tool}" id="lu-board" viewBox="${vx} ${vy} ${vw} ${vh}" style="aspect-ratio: ${vw} / ${vh}; max-width: calc(var(--lu-h) * ${(vw / vh).toFixed(4)})" role="img" aria-label="${d.court === 'full' ? '全場' : '半場'}球場">
            <defs>${LU_PENS.map((c, i) => `<marker id="lu-arrow-${i}" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="${c}"/></marker>`).join('')}</defs>
            <rect class="lu-free" x="${vx}" y="${vy}" width="${vw}" height="${vh}"/>
            <rect class="lu-court" x="0" y="${d.court === 'full' ? 0 : 9}" width="9" height="${d.court === 'full' ? 18 : 9}"/>
            ${d.court === 'full' ? '<line class="lu-line" x1="0" y1="6" x2="9" y2="6"/>' : ''}
            <line class="lu-line" x1="0" y1="12" x2="9" y2="12"/>
            ${d.court === 'half' ? '<rect class="lu-court lu-court--far" x="0" y="7.2" width="9" height="1.8"/>' : ''}
            <rect class="lu-outline" x="0" y="${d.court === 'full' ? 0 : 9}" width="9" height="${d.court === 'full' ? 18 : 9}"/>
            ${d.court === 'half' ? '<line class="lu-line" x1="0" y1="7.2" x2="0" y2="9"/><line class="lu-line" x1="9" y1="7.2" x2="9" y2="9"/>' : ''}
            ${zones}
            <line class="lu-net" x1="-0.6" y1="9" x2="9.6" y2="9"/>
            <circle class="lu-net-post" cx="-0.6" cy="9" r="0.14"/><circle class="lu-net-post" cx="9.6" cy="9" r="0.14"/>
            <text class="lu-label" x="4.5" y="${d.court === 'full' ? -0.5 : 7.9}">${d.court === 'full' ? '對手' : '對面'}</text>
            <g id="lu-strokes">${frame.strokes.map(luStrokePath).join('')}<path id="lu-live" class="lu-stroke" d=""/></g>
            ${opp}
            ${d.players.map((p, i) => luTokenSvg(p, luPlayerPos(frame, p, i), i)).join('')}
            <g class="lu-ball" data-kind="ball" style="transform: translate(${bx}px, ${by}px)" role="button" aria-label="排球">
                <circle class="lu-token__hit" r="0.8"/>
                <g class="lu-ball__art" transform="scale(0.36)">${LU_BALL_ART}</g>
            </g>
        </svg>`;
}

function luSteps() {
    const frames = luState.data.frames;
    return `
        <div class="lu-steps">
            <div class="lu-side__title"><span>步驟</span>${frames.length > 1 ? `<button type="button" class="court-btn" onclick="luPlay()"><i class="fas fa-${luState.playTimer ? 'stop' : 'play'}"></i> ${luState.playTimer ? '停止' : '播放'}</button>` : ''}</div>
            <div class="lu-steps__row">
                ${frames.map((f, i) => `<button type="button" class="lu-step${i === luState.step ? ' is-active' : ''}" onclick="luGoStep(${i})" aria-label="第 ${i + 1} 步" aria-pressed="${i === luState.step}">${i + 1}</button>`).join('')}
                <button type="button" class="lu-step lu-step--add" onclick="luAddStep()" title="從這一步接著排下一步" aria-label="加一步" ${frames.length >= 30 ? 'disabled' : ''}><i class="fas fa-plus"></i></button>
            </div>
            <textarea class="lu-note" rows="3" maxlength="500" placeholder="${frames.length > 1 ? `第 ${luState.step + 1} 步的講解` : '寫下講解，例如：舉球從 1 號位插上，大砲準備攻擊'}" aria-label="第 ${luState.step + 1} 步的講解" oninput="luSetNote(this.value)">${escapeHtml(luFrame().note || '')}</textarea>
            ${frames.length > 1 ? `<button type="button" class="link-btn link-btn--danger" onclick="luDeleteStep()">刪除第 ${luState.step + 1} 步</button>` : ''}
        </div>`;
}

function luNameControl(player) {
    const known = luState.members.some((m) => m.username === player.name);
    const custom = player.name && !known;
    const active = luState.members.filter((m) => m.member_type === 'active');
    const retired = luState.members.filter((m) => m.member_type !== 'active');
    const opt = (m) => `<option value="${escapeHtml(m.username)}" ${m.username === player.name ? 'selected' : ''}>${escapeHtml(displayName(m.username))}</option>`;
    return `
        <select class="lu-player__name" onchange="luPickName('${player.id}', this.value)" aria-label="球員">
            <option value="" ${!player.name ? 'selected' : ''}>選人</option>
            ${active.length ? `<optgroup label="現役">${active.map(opt).join('')}</optgroup>` : ''}
            ${retired.length ? `<optgroup label="退休">${retired.map(opt).join('')}</optgroup>` : ''}
            <option value="__custom" ${custom ? 'selected' : ''}>自訂名字…</option>
        </select>
        ${custom || luState.customFor === player.id ? `<input class="lu-player__custom" type="text" maxlength="20" value="${escapeHtml(player.name)}" placeholder="名字" aria-label="自訂名字" oninput="luSetName('${player.id}', this.value)">` : ''}`;
}

function luPlayerRow(p) {
    const role = luRole(p.role);
    return `
        <li class="lu-player${luState.selected === p.id ? ' is-selected' : ''}" data-id="${p.id}">
            <button type="button" class="lu-player__dot" style="--role:${role.color}; color:${role.ink}" onclick="luSelect('${p.id}')" title="${p.slot ? `${p.slot} 號位` : '場邊'}" aria-label="在球場上標出${role.label}">${role.short}</button>
            <select class="lu-player__role" onchange="luSetRole('${p.id}', this.value)" aria-label="角色">
                ${LU_ROLES.map((r) => `<option value="${r.key}" ${r.key === (p.role || '') ? 'selected' : ''}>${r.label}</option>`).join('')}
            </select>
            <div class="lu-player__who">${luNameControl(p)}</div>
            <button type="button" class="icon-btn icon-btn--plain" onclick="luRemovePlayer('${p.id}')" aria-label="移除" title="移除"><i class="fas fa-times"></i></button>
        </li>`;
}

function luPanel() {
    const players = luState.data.players;
    return `
        <div class="lu-side__title"><span>球員 <small>${players.length} 人</small></span>
            <button type="button" class="link-btn" onclick="luAddPlayer()" ${players.length >= LU_MAX_PLAYERS ? 'disabled' : ''}>＋ 加一位</button></div>
        <ul class="lu-players">${players.map(luPlayerRow).join('')}</ul>
        ${players.length >= 6 ? '<p class="lu-side__hint">第 7 位開始會放在場邊，可以拖進場換人。</p>' : ''}`;
}

// --- board interaction ---------------------------------------------------------------

function luSvgPoint(svg, event) {
    const pt = svg.createSVGPoint();
    pt.x = event.clientX;
    pt.y = event.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM().inverse());
    const [vx, vy, vw, vh] = LU_VIEW[luState.data.court];
    return [Math.min(vx + vw - 0.3, Math.max(vx + 0.3, p.x)), Math.min(vy + vh - 0.3, Math.max(vy + 0.3, p.y))];
}

function luBindBoard() {
    const svg = document.getElementById('lu-board');
    if (!svg) return;
    let drag = null;
    svg.addEventListener('pointerdown', (event) => {
        if (event.button !== undefined && event.button !== 0) return;
        const target = event.target.closest('[data-kind]');
        const point = luSvgPoint(svg, event);
        if (luState.tool === 'move' && target) {
            event.preventDefault();
            const [x, y] = luTargetPos(target);
            drag = { el: target, dx: x - point[0], dy: y - point[1], moved: false };
            svg.setPointerCapture(event.pointerId);
            target.classList.add('is-dragging');
            svg.classList.remove('is-animating');
        } else if (luState.tool !== 'move') {
            event.preventDefault();
            drag = { stroke: { kind: luState.tool, color: luState.pen, pts: [point] } };
            svg.setPointerCapture(event.pointerId);
        }
    });
    svg.addEventListener('pointermove', (event) => {
        if (!drag) return;
        const point = luSvgPoint(svg, event);
        if (drag.el) {
            const x = +(point[0] + drag.dx).toFixed(2);
            const y = +(point[1] + drag.dy).toFixed(2);
            drag.el.style.transform = `translate(${x}px, ${y}px)`;
            drag.pos = [x, y];
            drag.moved = true;
        } else if (drag.stroke) {
            const pts = drag.stroke.pts;
            if (drag.stroke.kind === 'arrow') pts[1] = point;
            else {
                const last = pts[pts.length - 1];
                if (Math.hypot(point[0] - last[0], point[1] - last[1]) > 0.12) pts.push(point);
            }
            const live = document.getElementById('lu-live');
            live.setAttribute('d', pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' '));
            live.setAttribute('stroke', drag.stroke.color);
            if (drag.stroke.kind === 'arrow') live.setAttribute('marker-end', `url(#lu-arrow-${LU_PENS.indexOf(drag.stroke.color)})`);
        }
    });
    const end = () => {
        if (!drag) return;
        const current = drag;
        drag = null;
        if (current.el) {
            current.el.classList.remove('is-dragging');
            if (current.moved) {
                luSetTargetPos(current.el, current.pos);
                luChanged();
            } else if (current.el.dataset.kind === 'player') {
                luSelect(current.el.dataset.id);
            }
        } else if (current.stroke) {
            const pts = current.stroke.pts;
            const long = pts.length > 1 && Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]) > 0.3;
            if (long) {
                current.stroke.pts = pts.map(([x, y]) => [+x.toFixed(2), +y.toFixed(2)]);
                luFrame().strokes.push(current.stroke);
                luChanged();
            }
            luRender();
        }
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
}

function luTargetPos(el) {
    const frame = luFrame();
    if (el.dataset.kind === 'ball') return frame.ball || [7.5, 17.6];
    if (el.dataset.kind === 'opp') return frame.opp[Number(el.dataset.index)];
    const index = luState.data.players.findIndex((p) => p.id === el.dataset.id);
    return luPlayerPos(frame, luState.data.players[index], index);
}

function luSetTargetPos(el, pos) {
    const frame = luFrame();
    if (el.dataset.kind === 'ball') frame.ball = pos;
    else if (el.dataset.kind === 'opp') frame.opp[Number(el.dataset.index)] = pos;
    else {
        frame.pos = frame.pos || {};
        frame.pos[el.dataset.id] = pos;
    }
}

// --- actions -------------------------------------------------------------------------

function luSetCourt(court) {
    luState.data.court = court;
    luChanged();
    luRender();
}

function luSetTool(tool) {
    luState.tool = tool;
    luRender();
}

function luToggleOpp() {
    luState.data.showOpp = !luState.data.showOpp;
    luChanged();
    luRender();
}

function luRotate(direction) {
    // clockwise: the player in zone 2 goes to 1, 1 -> 6, 6 -> 5 ...
    const frame = luFrame();
    luState.data.players.forEach((p) => {
        if (!p.slot) return;
        p.slot = direction > 0 ? (p.slot === 1 ? 6 : p.slot - 1) : (p.slot === 6 ? 1 : p.slot + 1);
        frame.pos[p.id] = [...LU_SLOT_POS[p.slot]];
    });
    luChanged();
    luAnimateRender();
}

function luResetPositions() {
    const frame = luFrame();
    luState.data.players.forEach((p, i) => { frame.pos[p.id] = p.slot ? [...LU_SLOT_POS[p.slot]] : luBenchPos(i); });
    frame.opp = [1, 2, 3, 4, 5, 6].map((slot) => [9 - LU_SLOT_POS[slot][0], 18 - LU_SLOT_POS[slot][1]]);
    luChanged();
    luAnimateRender();
}

function luUndoStroke() {
    luFrame().strokes.pop();
    luChanged();
    luRender();
}

function luClearStrokes() {
    luFrame().strokes = [];
    luChanged();
    luRender();
}

// Re-render, sliding the tokens from where they were drawn to where they are now.
function luAnimateRender() {
    const before = {};
    document.querySelectorAll('#lu-board [data-kind]').forEach((el) => { before[el.dataset.id || el.dataset.kind + (el.dataset.index || '')] = el.style.transform; });
    luRender();
    const svg = document.getElementById('lu-board');
    if (!svg) return;
    const after = [];
    svg.querySelectorAll('[data-kind]').forEach((el) => {
        const key = el.dataset.id || el.dataset.kind + (el.dataset.index || '');
        if (before[key] && before[key] !== el.style.transform) {
            after.push([el, el.style.transform]);
            el.style.transform = before[key];
        }
    });
    svg.getBoundingClientRect(); // apply the old positions before animating
    svg.classList.add('is-animating');
    after.forEach(([el, transform]) => { el.style.transform = transform; });
}

function luGoStep(index) {
    luState.step = index;
    luAnimateRender();
}

function luAddStep() {
    const frame = luFrame();
    const copy = { pos: JSON.parse(JSON.stringify(frame.pos || {})), opp: JSON.parse(JSON.stringify(frame.opp || [])), ball: [...(frame.ball || [7.5, 17.6])], strokes: [], note: '' };
    luState.data.frames.splice(luState.step + 1, 0, copy);
    luState.step += 1;
    luChanged();
    luRender();
    document.querySelector('.lu-note')?.focus();
}

async function luDeleteStep() {
    if (luState.data.frames.length < 2 || !(await uiConfirm(`刪除第 ${luState.step + 1} 步？`))) return;
    luState.data.frames.splice(luState.step, 1);
    luState.step = Math.max(0, luState.step - 1);
    luChanged();
    luRender();
}

function luPlay() {
    if (luState.playTimer) {
        clearInterval(luState.playTimer);
        luState.playTimer = 0;
        luRender();
        return;
    }
    luState.step = 0;
    luRender();
    luState.playTimer = setInterval(() => {
        if (luState.step >= luState.data.frames.length - 1 || !document.getElementById('lu-board')) {
            clearInterval(luState.playTimer);
            luState.playTimer = 0;
            luRender();
            return;
        }
        luState.step += 1;
        luAnimateRender();
    }, 1600);
    luRender();
}

function luSetNote(text) {
    luFrame().note = text;
    luChanged();
}

function luSelect(id) {
    luState.selected = luState.selected === id ? null : id;
    luRender();
}

function luSetRole(id, role) {
    const player = luState.data.players.find((p) => p.id === id);
    if (!player) return;
    player.role = role;
    luChanged();
    luRender();
}

function luPickName(id, value) {
    const player = luState.data.players.find((p) => p.id === id);
    if (!player) return;
    if (value === '__custom') {
        luState.customFor = id;
        if (luState.members.some((m) => m.username === player.name)) player.name = '';
    } else {
        luState.customFor = null;
        player.name = value;
    }
    luChanged();
    luRender();
    if (value === '__custom') document.querySelector(`.lu-player[data-id="${id}"] .lu-player__custom`)?.focus();
}

function luSetName(id, value) {
    const player = luState.data.players.find((p) => p.id === id);
    if (!player) return;
    player.name = value.slice(0, 20);
    luChanged();
    // update the token label only (keep focus in the input)
    const svgOld = document.getElementById('lu-board');
    if (svgOld) svgOld.outerHTML = luBoardSvg();
    luBindBoard();
}

function luAddPlayer() {
    const players = luState.data.players;
    if (players.length >= LU_MAX_PLAYERS) return;
    const usedSlots = new Set(players.map((p) => p.slot).filter(Boolean));
    const freeSlot = [1, 2, 3, 4, 5, 6].find((s) => !usedSlots.has(s)) || null;
    const player = { id: luId(), name: '', role: freeSlot ? '' : 'L', slot: freeSlot };
    players.push(player);
    const pos = freeSlot ? [...LU_SLOT_POS[freeSlot]] : luBenchPos(players.length - 1);
    luState.data.frames.forEach((f) => { f.pos = f.pos || {}; f.pos[player.id] = [...pos]; });
    luState.selected = player.id;
    luChanged();
    luRender();
}

function luRemovePlayer(id) {
    const players = luState.data.players;
    const player = players.find((p) => p.id === id);
    if (!player) return;
    luState.data.players = players.filter((p) => p.id !== id);
    luState.data.frames.forEach((f) => { if (f.pos) delete f.pos[id]; });
    if (luState.selected === id) luState.selected = null;
    luChanged();
    luRender();
}

// --- saved lineups -------------------------------------------------------------------

async function luConfirmDiscard() {
    return !luState.dirty || (await uiConfirm('放棄目前的修改？這個隊形還沒存。', { ok: '放棄修改', cancel: '繼續編輯', danger: true }));
}

async function luOpen(value) {
    const lineup = luState.lineups.find((l) => String(l.id) === String(value));
    if (!lineup) return;
    if (!(await luConfirmDiscard())) {
        luRender();
        return;
    }
    Object.assign(luState, { id: lineup.id, name: lineup.name, data: JSON.parse(JSON.stringify(lineup.data)), step: 0, selected: null, dirty: false });
    luSaveDraft();
    luRender();
}

async function luNew() {
    if (!(await luConfirmDiscard())) return;
    Object.assign(luState, { id: null, name: '', data: luDefaultData(), step: 0, selected: null, dirty: false });
    luSaveDraft();
    luRender();
}

async function luSave(asNew) {
    if (!isCaptainRole()) return;
    let name = luState.name.trim();
    if (!name || asNew) {
        const typed = await uiPrompt(asNew ? '另存一份隊形' : '幫隊形取個名字', { value: asNew ? `${name} 2` : '', placeholder: '例如：5-1 接發 R1', ok: '存到隊上' });
        name = (typed || '').trim().slice(0, 40);
        if (!name) return;
    }
    const updating = luState.id && !asNew;
    try {
        const saved = await apiJson(updating ? `/api/lineups/${luState.id}` : '/api/lineups', {
            method: updating ? 'PUT' : 'POST', body: { name, data: luState.data },
        });
        luState.lineups = [saved, ...luState.lineups.filter((l) => l.id !== saved.id)];
        Object.assign(luState, { id: saved.id, name: saved.name, dirty: false });
        luSaveDraft();
        luRender();
        showToast(updating ? '已儲存' : `已存到隊上：${saved.name}`, 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function luRename() {
    const name = ((await uiPrompt('隊形名稱', { value: luState.name })) || '').trim().slice(0, 40);
    if (!name || name === luState.name) return;
    luState.name = name;
    luSave(false);
}

async function luDelete() {
    const lineup = luState.lineups.find((l) => l.id === luState.id);
    if (!lineup || !(await uiConfirm(`刪除「${lineup.name}」？隊上的人都會看不到。`))) return;
    try {
        await apiJson(`/api/lineups/${lineup.id}`, { method: 'DELETE' });
        luState.lineups = luState.lineups.filter((l) => l.id !== lineup.id);
        luState.id = null;
        luState.dirty = true;
        luSaveDraft();
        luRender();
        showToast('已刪除（畫面上的還留著，可以再存一次）', 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
}
