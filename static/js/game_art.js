// ==========================================
// 排球派對 — drawing: the arena, the players, the ball, effects and the HUD.
// The game (game.js) runs in a 960×540 world; everything here only paints a state.
// ==========================================

const VBA = {
    FAR_Y: 436, NEAR_Y: 540,           // the court floor seen in perspective: far edge, near edge
    INK: '#0b1020',
    SKIN: ['#f8d6b8', '#f1c39c', '#e9b48a'],
    HAIR: ['#2a1b14', '#3b2417', '#1d1512', '#5a3825'],
    font: (w, px) => `${w} ${px}px "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif`,
};

const vbArt = { bg: null, ball: null, parts: [], trail: [], cut: null, flashAt: 0, flashColor: '#fff', lastT: 0, crowdSeed: [] };

// ---------------------------------------------------------------------------------- helpers

function vbaHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
}

function vbaRound(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
}

function vbaShade(hex, amt) { // amt -1..1: darker / lighter
    const n = parseInt(hex.slice(1), 16);
    const f = (c) => Math.round(amt < 0 ? c * (1 + amt) : c + (255 - c) * amt);
    const r = f(n >> 16 & 255);
    const g = f(n >> 8 & 255);
    const b = f(n & 255);
    return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

// Where a point on the floor at depth d (0 = far edge, 1 = near edge) lands on screen.
function vbaFloorY(d) { return VBA.FAR_Y + (VBA.NEAR_Y - VBA.FAR_Y) * d; }
function vbaFloorX(x, d) { const k = 0.86 + 0.24 * d; return VB.W / 2 + (x - VB.W / 2) * k; }
const VBA_PLAY_D = (VB.FLOOR - VBA.FAR_Y) / (VBA.NEAR_Y - VBA.FAR_Y); // depth of the line the players run on

// ---------------------------------------------------------------------------------- arena

function vbaBackground() {
    if (vbArt.bg) return vbArt.bg;
    const c = document.createElement('canvas');
    c.width = VB.W * 2; c.height = VB.H * 2;
    const g = c.getContext('2d');
    g.scale(2, 2);
    // roof and walls
    const wall = g.createLinearGradient(0, 0, 0, VBA.FAR_Y);
    wall.addColorStop(0, '#070b1a');
    wall.addColorStop(0.45, '#141c3d');
    wall.addColorStop(1, '#25305e');
    g.fillStyle = wall;
    g.fillRect(0, 0, VB.W, VBA.FAR_Y);
    // roof trusses
    g.strokeStyle = 'rgba(148,163,255,0.08)';
    g.lineWidth = 2;
    for (let x = -40; x < VB.W + 80; x += 80) {
        g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 40, 46); g.lineTo(x + 80, 0); g.stroke();
    }
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fillRect(0, 44, VB.W, 4);
    // light rigs
    for (let i = 0; i < 7; i += 1) {
        const x = 60 + i * 140;
        const beam = g.createLinearGradient(x, 50, x, 420);
        beam.addColorStop(0, 'rgba(255,244,214,0.20)');
        beam.addColorStop(1, 'rgba(255,244,214,0)');
        g.fillStyle = beam;
        g.beginPath(); g.moveTo(x - 14, 52); g.lineTo(x + 14, 52); g.lineTo(x + 90, 430); g.lineTo(x - 90, 430); g.closePath(); g.fill();
        const glow = g.createRadialGradient(x, 52, 1, x, 52, 46);
        glow.addColorStop(0, 'rgba(255,250,235,0.95)');
        glow.addColorStop(0.25, 'rgba(255,240,200,0.45)');
        glow.addColorStop(1, 'rgba(255,240,200,0)');
        g.fillStyle = glow;
        g.fillRect(x - 46, 6, 92, 92);
        g.fillStyle = '#2b3357';
        vbaRound(g, x - 20, 46, 40, 9, 3); g.fill();
        g.fillStyle = '#fffaf0';
        vbaRound(g, x - 16, 52, 32, 4, 2); g.fill();
    }
    // big wordmark on the back wall
    g.save();
    g.globalAlpha = 0.07;
    g.fillStyle = '#ffffff';
    g.font = VBA.font(900, 92);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('NTUEE VOLLEY', VB.W / 2, 118);
    g.restore();
    // stands: tiers of people
    const tiers = [
        { y: 176, h: 50, hue: 0.0 }, { y: 226, h: 52, hue: 0.12 }, { y: 278, h: 54, hue: 0.24 }, { y: 332, h: 56, hue: 0.36 },
    ];
    const shirts = ['#f05a28', '#2f6fd6', '#f5f5f4', '#facc15', '#a855f7', '#22c55e', '#ef4444', '#0ea5e9', '#e879f9'];
    let seed = 12345;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    tiers.forEach((tier, ti) => {
        const step = g.createLinearGradient(0, tier.y, 0, tier.y + tier.h);
        step.addColorStop(0, `rgba(10,14,34,${0.55 - ti * 0.06})`);
        step.addColorStop(1, `rgba(30,38,80,${0.65 - ti * 0.06})`);
        g.fillStyle = step;
        g.fillRect(0, tier.y, VB.W, tier.h);
        g.fillStyle = 'rgba(255,255,255,0.05)';
        g.fillRect(0, tier.y + tier.h - 3, VB.W, 3);
        const size = 7 + ti * 1.6;
        for (let x = 6 + rnd() * 10; x < VB.W; x += size * 2.2 + rnd() * 6) {
            if (rnd() < 0.12) continue;
            const y = tier.y + tier.h - 4 - rnd() * 4;
            const shade = 0.25 + ti * 0.12;
            g.globalAlpha = shade;
            g.fillStyle = shirts[Math.floor(rnd() * shirts.length)];
            vbaRound(g, x - size, y - size * 1.4, size * 2, size * 1.6, size * 0.7); g.fill();
            g.fillStyle = VBA.SKIN[Math.floor(rnd() * 3)];
            g.beginPath(); g.arc(x, y - size * 2, size * 0.78, 0, Math.PI * 2); g.fill();
            g.fillStyle = VBA.HAIR[Math.floor(rnd() * 4)];
            g.beginPath(); g.arc(x, y - size * 2.2, size * 0.8, Math.PI, 0); g.fill();
            g.globalAlpha = 1;
            vbArt.crowdSeed.push({ x, y: y - size * 2, s: size, tier: ti });
        }
    });
    const dim = g.createLinearGradient(0, 160, 0, 392);
    dim.addColorStop(0, 'rgba(7,11,26,0.65)');
    dim.addColorStop(1, 'rgba(7,11,26,0.05)');
    g.fillStyle = dim;
    g.fillRect(0, 160, VB.W, 232);
    // LED board frame (the text scrolls, drawn live)
    g.fillStyle = '#05070f';
    g.fillRect(0, 392, VB.W, VBA.FAR_Y - 392);
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(0, 392, VB.W, 2);
    // the floor
    vbaFloor(g);
    vbArt.bg = c;
    return c;
}

function vbaFloor(g) {
    const poly = (pts) => { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); };
    const quad = (x0, x1, d0, d1) => poly([[vbaFloorX(x0, d0), vbaFloorY(d0)], [vbaFloorX(x1, d0), vbaFloorY(d0)], [vbaFloorX(x1, d1), vbaFloorY(d1)], [vbaFloorX(x0, d1), vbaFloorY(d1)]]);
    // free zone (blue) and the court (orange) — like a pro court
    const free = g.createLinearGradient(0, VBA.FAR_Y, 0, VBA.NEAR_Y);
    free.addColorStop(0, '#1e3a8a');
    free.addColorStop(1, '#2748b0');
    g.fillStyle = free;
    quad(-200, VB.W + 200, 0, 1); g.fill();
    const court = g.createLinearGradient(0, VBA.FAR_Y, 0, VBA.NEAR_Y);
    court.addColorStop(0, '#d9641f');
    court.addColorStop(1, '#f2803a');
    g.fillStyle = court;
    quad(VB.COURT_L, VB.COURT_R, 0.12, 0.92); g.fill();
    // wood grain
    g.save();
    quad(-200, VB.W + 200, 0, 1); g.clip();
    for (let i = 0; i < 26; i += 1) {
        const d = i / 26;
        g.strokeStyle = `rgba(0,0,0,${0.05 + (i % 3) * 0.015})`;
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(vbaFloorX(-200, d), vbaFloorY(d)); g.lineTo(vbaFloorX(VB.W + 200, d), vbaFloorY(d)); g.stroke();
    }
    // gloss
    const gloss = g.createLinearGradient(0, VBA.FAR_Y, 0, VBA.NEAR_Y);
    gloss.addColorStop(0, 'rgba(255,255,255,0.16)');
    gloss.addColorStop(0.35, 'rgba(255,255,255,0.02)');
    gloss.addColorStop(1, 'rgba(255,255,255,0.08)');
    g.fillStyle = gloss;
    g.fillRect(0, VBA.FAR_Y, VB.W, VBA.NEAR_Y - VBA.FAR_Y);
    for (let i = 0; i < 7; i += 1) {
        const x = 60 + i * 140;
        const spot = g.createRadialGradient(x, VBA.FAR_Y + 24, 2, x, VBA.FAR_Y + 24, 90);
        spot.addColorStop(0, 'rgba(255,248,230,0.22)');
        spot.addColorStop(1, 'rgba(255,248,230,0)');
        g.fillStyle = spot;
        g.fillRect(x - 90, VBA.FAR_Y, 180, 70);
    }
    g.restore();
    // lines
    g.strokeStyle = 'rgba(255,255,255,0.92)';
    g.lineWidth = 3;
    g.lineJoin = 'round';
    poly([[vbaFloorX(VB.COURT_L, 0.12), vbaFloorY(0.12)], [vbaFloorX(VB.COURT_R, 0.12), vbaFloorY(0.12)],
        [vbaFloorX(VB.COURT_R, 0.92), vbaFloorY(0.92)], [vbaFloorX(VB.COURT_L, 0.92), vbaFloorY(0.92)]]);
    g.stroke();
    g.lineWidth = 2.5;
    [VB.NET_X - 150, VB.NET_X + 150].forEach((x) => {
        g.beginPath(); g.moveTo(vbaFloorX(x, 0.12), vbaFloorY(0.12)); g.lineTo(vbaFloorX(x, 0.92), vbaFloorY(0.92)); g.stroke();
    });
    g.lineWidth = 3.5;
    g.beginPath(); g.moveTo(vbaFloorX(VB.NET_X, 0.12), vbaFloorY(0.12)); g.lineTo(vbaFloorX(VB.NET_X, 0.92), vbaFloorY(0.92)); g.stroke();
    // logo at center court
    g.save();
    g.globalAlpha = 0.16;
    g.fillStyle = '#ffffff';
    g.font = VBA.font(900, 30);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.setTransform(2, 0, -0.5, 0.5, 0, 0);
    g.restore();
    // floor edge shading near the bottom
    const edge = g.createLinearGradient(0, VBA.NEAR_Y - 30, 0, VBA.NEAR_Y);
    edge.addColorStop(0, 'rgba(0,0,0,0)');
    edge.addColorStop(1, 'rgba(0,0,0,0.25)');
    g.fillStyle = edge;
    g.fillRect(0, VBA.NEAR_Y - 30, VB.W, 30);
}

function vbaLed(ctx, t) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 396, VB.W, VBA.FAR_Y - 400);
    ctx.clip();
    const text = '台大電機女排  ★  NTUEE WOMEN\'S VOLLEYBALL  ★  排球派對  ★  ';
    ctx.font = VBA.font(900, 22);
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(text).width;
    const off = -((t * 60) % w);
    ctx.shadowColor = '#fb923c';
    ctx.shadowBlur = 10;
    ctx.fillStyle = '#fdba74';
    for (let x = off; x < VB.W; x += w) ctx.fillText(text, x, 416);
    ctx.restore();
    // LED dots texture
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    for (let y = 398; y < VBA.FAR_Y - 2; y += 4) ctx.fillRect(0, y, VB.W, 1);
}

function vbaCrowd(ctx, s, t) {
    // a few fans jump up when something happens
    const hype = Math.max(0, 1 - (t - (vbArt.hypeAt || -9)) / 1.6);
    if (hype <= 0) return;
    ctx.save();
    vbArt.crowdSeed.forEach((f, i) => {
        if ((i * 7919) % 5) return;
        const bob = Math.abs(Math.sin(t * 9 + i)) * 6 * hype;
        ctx.globalAlpha = 0.35 + f.tier * 0.1;
        ctx.fillStyle = ['#fde047', '#fb923c', '#f9a8d4', '#93c5fd'][i % 4];
        ctx.beginPath(); ctx.arc(f.x + (i % 2 ? 6 : -6), f.y - bob - f.s * 0.9, f.s * 0.38, 0, Math.PI * 2); ctx.fill();
    });
    ctx.restore();
    // camera flashes
    if (Math.random() < 0.35 * hype) {
        const f = vbArt.crowdSeed[Math.floor(Math.random() * vbArt.crowdSeed.length)];
        if (f) {
            const glow = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, 16);
            glow.addColorStop(0, 'rgba(255,255,255,0.95)');
            glow.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = glow;
            ctx.fillRect(f.x - 16, f.y - 16, 32, 32);
        }
    }
}

function vbaNet(ctx) {
    const x = VB.NET_X;
    const top = VB.NET_TOP;
    const skewF = -10;   // far end shifted (a three-quarter view)
    const skewN = 12;
    const farTop = top - 26;
    const nearTop = top + 30;
    const bottom = top + 112;
    // posts
    const post = (px, y0, y1, w) => {
        const grad = ctx.createLinearGradient(px - w, 0, px + w, 0);
        grad.addColorStop(0, '#94a3b8'); grad.addColorStop(0.5, '#f8fafc'); grad.addColorStop(1, '#64748b');
        ctx.fillStyle = grad;
        vbaRound(ctx, px - w / 2, y0, w, y1 - y0, w / 2); ctx.fill();
    };
    post(x + skewF, farTop - 6, vbaFloorY(0.12), 6);
    // mesh
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x + skewF, farTop); ctx.lineTo(x + skewN, nearTop); ctx.lineTo(x + skewN, nearTop + (bottom - top)); ctx.lineTo(x + skewF, farTop + (bottom - top));
    ctx.closePath();
    ctx.fillStyle = 'rgba(8,12,28,0.28)';
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,0.32)';
    ctx.lineWidth = 0.8;
    for (let i = -12; i < 30; i += 1) {
        const yy = farTop + i * 7;
        ctx.beginPath(); ctx.moveTo(x + skewF, yy); ctx.lineTo(x + skewN, yy + (nearTop - farTop)); ctx.stroke();
    }
    for (let k = 0; k <= 6; k += 1) {
        const xx = x + skewF + (skewN - skewF) * (k / 6);
        ctx.beginPath(); ctx.moveTo(xx, 0); ctx.lineTo(xx, VB.H); ctx.stroke();
    }
    ctx.restore();
    // top tape and bottom cable
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x + skewF, farTop); ctx.lineTo(x + skewN, nearTop); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x + skewF, farTop + (bottom - top)); ctx.lineTo(x + skewN, nearTop + (bottom - top)); ctx.stroke();
    // antennas (red / white)
    [[x + skewF, farTop], [x + skewN, nearTop]].forEach(([ax, ay]) => {
        for (let i = 0; i < 6; i += 1) {
            ctx.fillStyle = i % 2 ? '#ffffff' : '#ef4444';
            ctx.fillRect(ax - 1.8, ay - 54 + i * 9, 3.6, 9);
        }
    });
    post(x + skewN, nearTop - 8, vbaFloorY(0.92), 8);
    // post pads
    ctx.fillStyle = '#1e3a8a';
    vbaRound(ctx, x + skewN - 8, nearTop + 60, 16, vbaFloorY(0.92) - nearTop - 60, 6); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = VBA.font(900, 9);
    ctx.textAlign = 'center';
    ctx.save();
    ctx.translate(x + skewN, nearTop + 104);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('NTUEE', 0, 3);
    ctx.restore();
}

// ---------------------------------------------------------------------------------- players

function vbaLook(p) {
    const h = vbaHash(p.id + (p.name || ''));
    return { skin: VBA.SKIN[h % 3], hair: VBA.HAIR[(h >>> 3) % 4], tail: (h >>> 6) % 3, };
}

function vbaPlayer(ctx, p, s, isMe, t) {
    const team = VB_TEAMS[p.side];
    const look = vbaLook(p);
    const face = p.face || vbDir(p.side);
    const air = Math.max(0, VB.GROUND_Y - p.y);
    const diving = (p.dive || 0) > 0 || (p.rest || 0) > 0;
    const pose = p.passPose ?? p.rk ?? ''; // 'under' 下手 / 'over' 上手
    const receiving = !!pose;
    const swinging = (p.swing || 0) > 0 || p.sw;
    const blocking = air > 20 && Math.abs(p.x - VB.NET_X) < 90 && !swinging;
    // shadow
    ctx.fillStyle = `rgba(0,0,0,${0.32 - Math.min(0.2, air / 600)})`;
    ctx.beginPath(); ctx.ellipse(p.x, VB.FLOOR + 3, 26 * (1 - Math.min(0.5, air / 400)), 6, 0, 0, Math.PI * 2); ctx.fill();
    ctx.save();
    ctx.translate(p.x, p.y);
    if (diving) {
        ctx.translate(0, 26);
        ctx.rotate(((p.diveDir || face) > 0 ? 1 : -1) * 1.25);
    }
    // aura for an armed 大招 / 鐵壁
    if (p.armed || p.wl || p.wall) {
        const pulse = 0.6 + Math.sin(t * 20) * 0.25;
        const aura = ctx.createRadialGradient(0, -12, 8, 0, -12, 64);
        aura.addColorStop(0, p.armed ? `rgba(251,146,60,${0.55 * pulse})` : `rgba(226,232,240,${0.5 * pulse})`);
        aura.addColorStop(1, 'rgba(251,146,60,0)');
        ctx.fillStyle = aura;
        ctx.beginPath(); ctx.arc(0, -12, 64, 0, Math.PI * 2); ctx.fill();
    }
    const crouch = pose === 'under' && air < 6 ? 7 : 0; // get low to 下手
    ctx.translate(0, crouch);
    const outline = 'rgba(11,16,32,0.55)';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // legs
    const walk = Math.sin(p.walk || 0) * 7;
    const tuck = air > 6 ? 10 : crouch;
    const legs = [[-8, walk], [8, -walk]];
    legs.forEach(([lx, sw]) => {
        const kneeX = lx + sw * 0.4 + face * (tuck ? 6 : 0);
        const kneeY = 30 - tuck * 0.6;
        const footX = lx + sw;
        const footY = 44 - tuck;
        ctx.strokeStyle = outline; ctx.lineWidth = 10.5;
        ctx.beginPath(); ctx.moveTo(lx, 14); ctx.lineTo(kneeX, kneeY); ctx.lineTo(footX, footY); ctx.stroke();
        ctx.strokeStyle = look.skin; ctx.lineWidth = 8;
        ctx.beginPath(); ctx.moveTo(lx, 14); ctx.lineTo(kneeX, kneeY); ctx.lineTo(footX, footY); ctx.stroke();
        ctx.fillStyle = team.dark; // knee pad
        vbaRound(ctx, kneeX - 5, kneeY - 5, 10, 9, 4); ctx.fill();
        ctx.fillStyle = '#ffffff'; // shoe
        ctx.strokeStyle = outline; ctx.lineWidth = 1.5;
        vbaRound(ctx, footX - 7 + face * 2, footY - 2, 15, 7, 3.5); ctx.fill(); ctx.stroke();
        ctx.fillStyle = team.color;
        ctx.fillRect(footX - 4 + face * 2, footY + 1, 8, 2);
    });
    // shorts
    ctx.fillStyle = '#111827';
    ctx.strokeStyle = outline; ctx.lineWidth = 1.5;
    vbaRound(ctx, -15, 2, 30, 16, 6); ctx.fill(); ctx.stroke();
    ctx.fillStyle = team.color;
    ctx.fillRect(-15, 13, 30, 2.5);
    // arms behind the body (far arm)
    const arm = (side) => vbaArm(ctx, p, look, side, { face, pose, swinging, blocking, air, diving, t });
    arm(-1);
    // torso / jersey
    const jersey = ctx.createLinearGradient(-16, -26, 16, 8);
    jersey.addColorStop(0, team.light);
    jersey.addColorStop(1, team.color);
    ctx.fillStyle = jersey;
    ctx.beginPath();
    ctx.moveTo(-15, -22); ctx.quadraticCurveTo(0, -27, 15, -22);
    ctx.lineTo(16, 6); ctx.quadraticCurveTo(0, 10, -16, 6); ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = outline; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.9)'; // collar + side stripe
    ctx.beginPath(); ctx.moveTo(-6, -24); ctx.quadraticCurveTo(0, -18, 6, -24); ctx.lineTo(4, -25); ctx.quadraticCurveTo(0, -21, -4, -25); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillRect(-15, -14, 3, 18);
    ctx.fillStyle = '#ffffff';
    ctx.font = VBA.font(900, 14);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3; ctx.strokeStyle = team.dark;
    ctx.strokeText(String(p.num || ''), 0, -6);
    ctx.fillText(String(p.num || ''), 0, -6);
    // head
    vbaHead(ctx, p, look, face, s, t, swinging);
    arm(1);
    ctx.restore();
    // name tag
    const label = p.name || '';
    const tagY = p.y - 82 - (diving ? -40 : 0);
    ctx.font = VBA.font(800, 12);
    const short = label.length > 8 ? `${label.slice(0, 7)}…` : label;
    const w = Math.min(124, ctx.measureText(short).width + 18);
    ctx.fillStyle = 'rgba(8,12,28,0.78)';
    vbaRound(ctx, p.x - w / 2, tagY - 10, w, 20, 10); ctx.fill();
    ctx.strokeStyle = p.ctrl === 'cpu' ? 'rgba(148,163,184,0.6)' : (VB_TAG_COLORS[p.ctrl] || team.light);
    ctx.lineWidth = 1.6; ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(short, p.x, tagY + 0.5);
    if (isMe) {
        const bob = Math.sin(t * 6) * 2;
        ctx.fillStyle = '#fde047';
        ctx.beginPath(); ctx.moveTo(p.x - 7, tagY - 22 + bob); ctx.lineTo(p.x + 7, tagY - 22 + bob); ctx.lineTo(p.x, tagY - 13 + bob); ctx.closePath(); ctx.fill();
    }
}

function vbaArm(ctx, p, look, side, st) {
    const { face, pose, swinging, blocking, air, diving, t } = st;
    const near = side > 0;
    const sx = face * (near ? 10 : -9) * 0.9;
    const sy = -18;
    let ex;
    let ey;
    let hx;
    let hy;
    if (diving) {
        ex = face * 18; ey = -24; hx = face * 30; hy = -34;
    } else if (pose === 'under' && air < 20) { // 下手: long straight arms together, forward and down — a platform
        hx = face * 50 + (near ? 1 : -1); hy = 10; ex = (sx + hx) / 2; ey = (sy + hy) / 2; // straight, locked elbows
    } else if (blocking) {
        ex = face * 6 + (near ? 4 : -4); ey = -46; hx = face * 10 + (near ? 5 : -5); hy = -70;
    } else if (swinging) { // 扣: the near arm high and back, then down through the ball
        const k = Math.min(1, (p.swing || 0.15) / 0.3);
        if (near) { ex = -face * 4 + face * 18 * (1 - k); ey = -46; hx = -face * 10 + face * 34 * (1 - k); hy = -68 + 40 * (1 - k); } else { ex = face * 14; ey = -36; hx = face * 22; hy = -48; }
    } else if (pose) { // 上手 (or a set in the air): hands up over the forehead
        ex = face * 10 + (near ? 3 : -3); ey = -46; hx = face * 14 + (near ? 4 : -4); hy = -66;
    } else if (air > 20) {
        ex = face * (near ? 12 : 4); ey = -40; hx = face * (near ? 18 : 8); hy = -60;
    } else {
        const swing = Math.sin((p.walk || 0) + (near ? 0 : Math.PI)) * 6;
        ex = face * 6 + swing * 0.5; ey = 0; hx = face * 10 + swing; hy = 14 + Math.sin(t * 3) * 0.8;
    }
    ctx.strokeStyle = 'rgba(11,16,32,0.55)'; ctx.lineWidth = 9;
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.lineTo(hx, hy); ctx.stroke();
    ctx.strokeStyle = look.skin; ctx.lineWidth = 6.8;
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.lineTo(hx, hy); ctx.stroke();
    // sleeve
    ctx.strokeStyle = VB_TEAMS[p.side].color; ctx.lineWidth = 9;
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + (ex - sx) * 0.3, sy + (ey - sy) * 0.3); ctx.stroke();
    ctx.fillStyle = look.skin;
    ctx.beginPath(); ctx.arc(hx, hy, 4.4, 0, Math.PI * 2); ctx.fill();
    if (near && pose === 'under' && air < 20 && !diving) { // clasped hands at the end of the platform
        ctx.fillStyle = look.skin;
        ctx.strokeStyle = 'rgba(11,16,32,0.55)'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.ellipse(hx + face * 2, hy + 1, 5.5, 4.5, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    if (pose === 'over' && !swinging && !blocking && !diving) { // open fingers, like a set
        ctx.strokeStyle = look.skin; ctx.lineWidth = 2;
        for (let i = -1; i <= 1; i += 1) {
            ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx + face * 3 + i * 3, hy - 6); ctx.stroke();
        }
    }
}

function vbaHead(ctx, p, look, face, s, t, swinging) {
    const hy = -40;
    const team = VB_TEAMS[p.side];
    const outline = 'rgba(11,16,32,0.6)';
    // ponytail swings with movement
    const sway = vbClamp(-(p.vx || 0) / 340, -1, 1) * 8 + Math.sin(t * 7 + p.x * 0.05) * 1.5 + (p.vy || 0) / 260;
    ctx.fillStyle = look.hair;
    ctx.strokeStyle = outline; ctx.lineWidth = 1.4;
    ctx.beginPath();
    const tx = -face * 14;
    if (look.tail === 2) { // bun
        ctx.arc(-face * 9, hy - 12, 7, 0, Math.PI * 2);
    } else {
        ctx.moveTo(tx, hy - 6);
        ctx.quadraticCurveTo(tx - face * 12 + sway, hy + 2, tx - face * 8 + sway * 1.4, hy + 18 + (look.tail ? 6 : 0));
        ctx.quadraticCurveTo(tx - face * 2, hy + 8, tx + face * 2, hy - 2);
    }
    ctx.fill(); ctx.stroke();
    // head
    ctx.fillStyle = look.skin;
    ctx.beginPath(); ctx.arc(0, hy, 16, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = outline; ctx.lineWidth = 1.6; ctx.stroke();
    // hair cap + bangs
    ctx.fillStyle = look.hair;
    ctx.beginPath();
    ctx.arc(0, hy - 1, 16.6, Math.PI * 0.95, Math.PI * 2.05);
    ctx.quadraticCurveTo(face * 6, hy - 6, -face * 2, hy - 4);
    ctx.quadraticCurveTo(-face * 10, hy - 2, -16 * 0.98, hy + 2);
    ctx.closePath(); ctx.fill();
    // headband
    ctx.strokeStyle = team.color; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(0, hy, 15.5, Math.PI * 1.08, Math.PI * 1.92); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.65)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(0, hy, 16.8, Math.PI * 1.15, Math.PI * 1.4); ctx.stroke();
    // face looks at the ball
    const b = s.ball;
    const ang = Math.atan2(b.y - (p.y + hy), b.x - p.x);
    const ex = face * 6;
    [-1, 1].forEach((k) => {
        const x = ex + k * 5.2;
        const y = hy + 1;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.ellipse(x, y, 3.2, 4, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#1f2937';
        ctx.beginPath(); ctx.arc(x + Math.cos(ang) * 1.3, y + Math.sin(ang) * 1.6, 2.2, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(x + Math.cos(ang) * 1.3 - 0.8, y + Math.sin(ang) * 1.6 - 0.9, 0.7, 0, Math.PI * 2); ctx.fill();
    });
    ctx.fillStyle = 'rgba(244,114,182,0.35)';
    ctx.beginPath(); ctx.ellipse(ex - 8, hy + 7, 3, 1.8, 0, 0, Math.PI * 2); ctx.ellipse(ex + 8, hy + 7, 3, 1.8, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#7c2d12'; ctx.lineWidth = 1.4;
    ctx.beginPath();
    if (swinging) { ctx.fillStyle = '#7c2d12'; ctx.ellipse(ex, hy + 9, 2.6, 2.2, 0, 0, Math.PI * 2); ctx.fill(); } else { ctx.arc(ex, hy + 7, 3, 0.2 * Math.PI, 0.8 * Math.PI); ctx.stroke(); }
}

// ---------------------------------------------------------------------------------- ball

function vbaBallArt() {
    if (!vbArt.ball) {
        const panels = [
            ['M0 0Q-0.508 -0.356 0 -1A1 1 0 0 1 0.866 0.5Q0.562 -0.262 0 0Z', '#ffd23f'],
            ['M0 0Q0.562 -0.262 0.866 0.5A1 1 0 0 1 -0.866 0.5Q-0.054 0.618 0 0Z', '#1f5fd1'],
            ['M0 0Q-0.054 0.618 -0.866 0.5A1 1 0 0 1 0 -1Q-0.508 -0.356 0 0Z', '#fbfaf5'],
        ].map(([d, color]) => [new Path2D(d), color]);
        vbArt.ball = { panels, seam: new Path2D('M0.616 -0.788Q0.395 -0.144 0.51 0.206M0.375 0.927Q-0.073 0.414 -0.433 0.339M-0.99 -0.139Q-0.322 -0.27 -0.077 -0.545') };
    }
    return vbArt.ball;
}

const VBA_FX_COLORS = {
    perfect: ['#fde047', '#f59e0b'], quick: ['#67e8f9', '#06b6d4'], super: ['#fb923c', '#ef4444'], fire: ['#f97316', '#dc2626'],
    triple: ['#fef08a', '#facc15'], double: ['#f0abfc', '#8b5cf6'], tornado: ['#5eead4', '#14b8a6'], thunder: ['#fde047', '#a3e635'],
    jumpserve: ['#fef3c7', '#fbbf24'], tip: ['#c4b5fd', '#a78bfa'],
};

function vbaBall(ctx, s, t) {
    const b = s.ball;
    const R = VB.BALL_R;
    const h = Math.max(0, VB.FLOOR - b.y);
    // floor shadow + a landing marker so it's easier to read
    ctx.fillStyle = `rgba(0,0,0,${0.3 - Math.min(0.2, h / 1400)})`;
    ctx.beginPath(); ctx.ellipse(b.x, VB.FLOOR + 3, R * (1.1 - Math.min(0.6, h / 600)), 4.5, 0, 0, Math.PI * 2); ctx.fill();
    const colors = VBA_FX_COLORS[s.fx];
    const speed = Math.hypot(b.vx, b.vy);
    // trail
    vbArt.trail.push({ x: b.x, y: b.y });
    if (vbArt.trail.length > 12) vbArt.trail.shift();
    if ((speed > 560 || colors) && s.phase === 'play') {
        vbArt.trail.forEach((pt, i) => {
            const k = i / vbArt.trail.length;
            ctx.globalAlpha = k * (colors ? 0.55 : 0.25);
            ctx.fillStyle = colors ? colors[i % 2] : '#ffffff';
            ctx.beginPath(); ctx.arc(pt.x, pt.y, R * (0.35 + k * 0.6), 0, Math.PI * 2); ctx.fill();
        });
        ctx.globalAlpha = 1;
        if (colors && Math.random() < 0.8) vbaSpawn(b.x, b.y, 1, { color: colors[Math.floor(Math.random() * 2)], speed: 60, life: 0.4, size: 3.5, kind: 'spark' });
    }
    if (colors && (s.fx === 'super' || s.fx === 'double' || s.fx === 'fire' || s.fx === 'triple')) {
        const glow = ctx.createRadialGradient(b.x, b.y, R * 0.6, b.x, b.y, R * 3.2);
        glow.addColorStop(0, `${colors[0]}cc`);
        glow.addColorStop(1, `${colors[1]}00`);
        ctx.fillStyle = glow;
        ctx.beginPath(); ctx.arc(b.x, b.y, R * 3.2, 0, Math.PI * 2); ctx.fill();
    }
    if (s.fx === 'tornado') {
        ctx.strokeStyle = 'rgba(94,234,212,0.7)';
        ctx.lineWidth = 2;
        for (let i = 0; i < 3; i += 1) {
            ctx.beginPath(); ctx.ellipse(b.x, b.y, R * 1.9, R * 0.7, t * 12 + i * 2.1, 0, Math.PI * 1.4); ctx.stroke();
        }
    }
    const art = vbaBallArt();
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.spin || 0);
    ctx.scale(R, R);
    art.panels.forEach(([path, color]) => { ctx.fillStyle = color; ctx.fill(path); });
    ctx.lineWidth = 0.09; ctx.strokeStyle = '#163a7a';
    art.panels.forEach(([path]) => ctx.stroke(path));
    ctx.lineWidth = 0.07; ctx.stroke(art.seam);
    ctx.restore();
    // shading + gloss (do not rotate)
    const shade = ctx.createRadialGradient(b.x - R * 0.35, b.y - R * 0.4, R * 0.2, b.x, b.y, R * 1.05);
    shade.addColorStop(0, 'rgba(255,255,255,0.55)');
    shade.addColorStop(0.45, 'rgba(255,255,255,0)');
    shade.addColorStop(1, 'rgba(0,0,0,0.28)');
    ctx.fillStyle = shade;
    ctx.beginPath(); ctx.arc(b.x, b.y, R, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(11,16,32,0.7)'; ctx.lineWidth = 1.4;
    ctx.stroke();
    if (s.phase === 'serve' && !s.coop) {
        const server = s.serverId !== undefined ? (s.players || []).find((p) => p.id === s.serverId) : vbServer(s);
        if (server && server.ctrl !== 'cpu') vbaHint(ctx, b.x, b.y - 36, server.ctrl === 'kb2' ? '右 Shift 發球・先 Enter 跳起來再按是跳發' : 'Shift 發球・先 Space 跳起來再按是跳發');
    }
}

function vbaHint(ctx, x, y, text) {
    ctx.font = VBA.font(800, 12);
    const w = ctx.measureText(text).width + 20;
    const bx = vbClamp(x - w / 2, 8, VB.W - w - 8);
    ctx.fillStyle = 'rgba(8,12,28,0.72)';
    vbaRound(ctx, bx, y - 12, w, 22, 11); ctx.fill();
    ctx.fillStyle = '#fef9c3';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + w / 2, y);
}

// ---------------------------------------------------------------------------------- 合作挑戰 bits

function vbaMachine(ctx, t) {
    const x = VB.W - 74;
    const base = VB.FLOOR + 6;
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath(); ctx.ellipse(x, base, 40, 7, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#334155'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(x - 24, base); ctx.lineTo(x - 8, 330); ctx.moveTo(x + 24, base); ctx.lineTo(x + 8, 330); ctx.stroke();
    const body = ctx.createLinearGradient(x - 40, 0, x + 40, 0);
    body.addColorStop(0, '#475569'); body.addColorStop(0.5, '#94a3b8'); body.addColorStop(1, '#334155');
    ctx.fillStyle = body;
    vbaRound(ctx, x - 40, 262, 80, 72, 16); ctx.fill();
    ctx.strokeStyle = 'rgba(11,16,32,0.6)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#0f172a';
    vbaRound(ctx, x - 30, 272, 60, 26, 8); ctx.fill();
    ctx.fillStyle = Math.sin(t * 6) > 0 ? '#22c55e' : '#16a34a';
    ctx.font = VBA.font(900, 13);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('發球機', x, 286);
    ctx.fillStyle = '#1e293b';
    ctx.beginPath(); ctx.arc(x - 26, 252, 16, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#0b1020';
    ctx.beginPath(); ctx.arc(x - 30, 250, 8, 0, Math.PI * 2); ctx.fill();
    [0, 1, 2].forEach((i) => {
        ctx.fillStyle = ['#ffd23f', '#1f5fd1', '#fbfaf5'][i];
        ctx.beginPath(); ctx.arc(x - 12 + i * 12, 318, 5, 0, Math.PI * 2); ctx.fill();
    });
}

function vbaOrders(ctx, s, t) {
    (s.coop?.orders || []).forEach((o) => {
        const kind = VB_ORDER_KINDS[o.kind];
        const frac = vbClamp(o.ttl / o.max, 0, 1);
        const urgent = frac < 0.3;
        const pulse = urgent ? 0.5 + Math.abs(Math.sin(t * 10)) * 0.5 : 1;
        // target zone on the floor
        const d0 = 0.2;
        const d1 = 0.85;
        const x0 = o.x - o.w / 2;
        const x1 = o.x + o.w / 2;
        ctx.save();
        ctx.globalAlpha = 0.35 + 0.25 * pulse;
        ctx.fillStyle = kind.color;
        ctx.beginPath();
        ctx.moveTo(vbaFloorX(x0, d0), vbaFloorY(d0)); ctx.lineTo(vbaFloorX(x1, d0), vbaFloorY(d0));
        ctx.lineTo(vbaFloorX(x1, d1), vbaFloorY(d1)); ctx.lineTo(vbaFloorX(x0, d1), vbaFloorY(d1)); ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.setLineDash([8, 6]); ctx.lineDashOffset = -t * 30;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
        // light beam + floating ticket
        const beam = ctx.createLinearGradient(0, VB.FLOOR - 120, 0, VB.FLOOR);
        beam.addColorStop(0, `${kind.color}00`);
        beam.addColorStop(1, `${kind.color}55`);
        ctx.fillStyle = beam;
        ctx.fillRect(x0 + 8, VB.FLOOR - 120, o.w - 16, 120);
        const cy = VB.FLOOR - 140 + Math.sin(t * 3 + o.id) * 4;
        ctx.fillStyle = 'rgba(8,12,28,0.85)';
        vbaRound(ctx, o.x - 42, cy - 24, 84, 48, 12); ctx.fill();
        ctx.strokeStyle = kind.color; ctx.lineWidth = 2; ctx.stroke();
        ctx.font = VBA.font(900, 20);
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(kind.icon, o.x - 20, cy - 2);
        ctx.fillStyle = '#ffffff';
        ctx.font = VBA.font(900, 14);
        ctx.fillText(kind.label, o.x + 12, cy - 6);
        ctx.fillStyle = '#cbd5e1';
        ctx.font = VBA.font(700, 10);
        ctx.fillText(`+${kind.base}`, o.x + 12, cy + 9);
        ctx.fillStyle = 'rgba(255,255,255,0.15)';
        vbaRound(ctx, o.x - 34, cy + 16, 68, 4, 2); ctx.fill();
        ctx.fillStyle = urgent ? '#ef4444' : kind.color;
        vbaRound(ctx, o.x - 34, cy + 16, 68 * frac, 4, 2); ctx.fill();
    });
}

// ---------------------------------------------------------------------------------- particles

function vbaSpawn(x, y, n, o = {}) {
    for (let i = 0; i < n; i += 1) {
        const a = o.angle !== undefined ? o.angle + (Math.random() - 0.5) * (o.spread ?? 1) : Math.random() * Math.PI * 2;
        const sp = (o.speed ?? 200) * (0.4 + Math.random() * 0.8);
        vbArt.parts.push({
            x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - (o.lift ?? 0), life: 0, max: (o.life ?? 0.6) * (0.6 + Math.random() * 0.6),
            size: (o.size ?? 3) * (0.6 + Math.random() * 0.8), color: Array.isArray(o.color) ? o.color[i % o.color.length] : (o.color || '#fff'),
            kind: o.kind || 'spark', g: o.g ?? 300, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 12,
        });
    }
    if (vbArt.parts.length > 600) vbArt.parts.splice(0, vbArt.parts.length - 600);
}

function vbaRing(x, y, color, size = 60, life = 0.45) {
    vbArt.parts.push({ x, y, vx: 0, vy: 0, life: 0, max: life, size, color, kind: 'ring', g: 0 });
}

function vbaParticles(ctx, dt) {
    vbArt.parts = vbArt.parts.filter((p) => (p.life += dt) < p.max);
    vbArt.parts.forEach((p) => {
        const k = p.life / p.max;
        p.vy += p.g * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += (p.vr || 0) * dt;
        if (p.kind === 'dust' && p.y > VB.FLOOR) { p.y = VB.FLOOR; p.vy *= -0.2; }
        ctx.globalAlpha = 1 - k;
        if (p.kind === 'ring') {
            ctx.strokeStyle = p.color; ctx.lineWidth = 4 * (1 - k) + 1;
            ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.2 + k), 0, Math.PI * 2); ctx.stroke();
        } else if (p.kind === 'confetti') {
            ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
            ctx.fillStyle = p.color; ctx.fillRect(-p.size, -p.size * 0.5, p.size * 2, p.size);
            ctx.restore();
        } else if (p.kind === 'dust') {
            ctx.fillStyle = p.color;
            ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (1 + k * 1.5), 0, Math.PI * 2); ctx.fill();
        } else if (p.kind === 'star') {
            ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
            ctx.fillStyle = p.color;
            ctx.beginPath();
            for (let i = 0; i < 5; i += 1) {
                const a = (i * 4 * Math.PI) / 5;
                ctx.lineTo(Math.cos(a) * p.size, Math.sin(a) * p.size);
            }
            ctx.closePath(); ctx.fill();
            ctx.restore();
        } else {
            ctx.strokeStyle = p.color; ctx.lineWidth = p.size; ctx.lineCap = 'round';
            ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03); ctx.stroke();
        }
    });
    ctx.globalAlpha = 1;
}

// Effects for something that happened in the game (host and guests alike).
function vbArtEvent(e, demo = false) {
    const x = e.x ?? VB.W / 2;
    const y = e.y ?? 300;
    const now = performance.now() / 1000;
    switch (e.kind) {
    case 'hit':
    case 'set':
        vbaSpawn(x, y, 7, { color: '#ffffff', speed: 140, life: 0.3, size: 2 });
        break;
    case 'spike':
        vbaSpawn(x, y, 16, { color: ['#fde047', '#ffffff', '#f59e0b'], speed: 380, life: 0.4, size: 2.6 });
        vbaRing(x, y, '#fde047', 46);
        break;
    case 'super':
    case 'double':
        vbaSpawn(x, y, 46, { color: e.kind === 'double' ? ['#f0abfc', '#8b5cf6', '#ffffff'] : ['#fb923c', '#ef4444', '#fde047'], speed: 560, life: 0.7, size: 3.4 });
        vbaRing(x, y, e.kind === 'double' ? '#f0abfc' : '#fb923c', 120, 0.6);
        vbaRing(x, y, '#ffffff', 70, 0.35);
        vbArt.flashAt = now; vbArt.flashColor = e.kind === 'double' ? '#f5d0fe' : '#fed7aa';
        vbArt.hypeAt = now;
        break;
    case 'block':
        vbaSpawn(x, y, 22, { color: ['#93c5fd', '#ffffff', '#c4b5fd'], speed: 320, life: 0.45, size: 3, kind: 'star', g: 500 });
        vbaRing(x, y, '#93c5fd', 70);
        vbArt.hypeAt = now;
        break;
    case 'dive':
        vbaSpawn(x, VB.FLOOR, 12, { color: 'rgba(255,237,213,0.7)', speed: 120, life: 0.5, size: 4, kind: 'dust', angle: -Math.PI / 2, spread: 2.6, g: 80 });
        break;
    case 'order':
        vbaSpawn(x, y, 26, { color: ['#fde047', '#86efac', '#ffffff'], speed: 300, life: 0.8, size: 5, kind: 'star', lift: 160, g: 380 });
        vbArt.hypeAt = now;
        break;
    case 'whistle':
        vbArt.hypeAt = now;
        break;
    case 'win':
        for (let i = 0; i < 6; i += 1) vbaSpawn(80 + i * 160, -10, 26, { color: ['#f05a28', '#2f6fd6', '#fde047', '#22c55e', '#f9a8d4', '#ffffff'], speed: 120, life: 3.2, size: 5, kind: 'confetti', angle: Math.PI / 2, spread: 2, g: 120 });
        vbArt.hypeAt = now + 2;
        break;
    case 'cutin':
        if (!demo) vbArt.cut = { text: e.text, who: e.who, side: e.side, color: e.color || '#fde047', t0: now, kind: 'move' };
        break;
    default:
        if (e.kind.startsWith('secret:')) {
            vbaSpawn(x, y, 30, { color: ['#f9a8d4', '#ffffff', '#c4b5fd'], speed: 300, life: 0.9, size: 4, kind: 'star', g: 120 });
            if (!demo) vbArt.cut = { text: e.text, who: e.who, side: e.side, color: '#f9a8d4', t0: now, kind: 'secret' };
        }
    }
}

// ---------------------------------------------------------------------------------- pops & HUD

function vbaText(ctx, text, x, y, px, fill, stroke = 'rgba(8,12,28,0.9)', weight = 900) {
    ctx.font = VBA.font(weight, px);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(3, px * 0.2);
    ctx.strokeStyle = stroke;
    ctx.strokeText(text, x, y);
    if (Array.isArray(fill)) {
        const g = ctx.createLinearGradient(0, y - px / 2, 0, y + px / 2);
        g.addColorStop(0, fill[0]); g.addColorStop(1, fill[1]);
        ctx.fillStyle = g;
    } else ctx.fillStyle = fill;
    ctx.fillText(text, x, y);
}

function vbaPops(ctx, s) {
    (s.pops || []).forEach((p) => {
        const age = s.t - p.t0;
        if (age < 0 || age > 1.4) return;
        if (p.kind === 'ring') {
            if (age < 0.5) {
                ctx.strokeStyle = `rgba(255,255,255,${0.75 * (1 - age / 0.5)})`;
                ctx.lineWidth = 3;
                ctx.beginPath(); ctx.ellipse(p.x, p.y + 2, 10 + age * 110, 4 + age * 14, 0, 0, Math.PI * 2); ctx.stroke();
            }
            return;
        }
        const pop = age < 0.14 ? 0.5 + (age / 0.14) * 0.7 : age < 0.24 ? 1.2 - ((age - 0.14) / 0.1) * 0.2 : 1;
        ctx.globalAlpha = 1 - Math.max(0, (age - 0.85) / 0.55);
        ctx.save();
        ctx.translate(vbClamp(p.x, 70, VB.W - 70), Math.max(40, p.y - age * 36));
        ctx.scale(pop, pop);
        ctx.rotate(-0.04);
        vbaText(ctx, p.text, 0, 0, Math.round(20 * (p.scale || 1)), ['#ffffff', p.color || '#fff']);
        ctx.restore();
        ctx.globalAlpha = 1;
    });
}

function vbaEnergy(ctx, x, y, w, value, side, t, align = 'left') {
    const full = value >= 100;
    const team = VB_TEAMS[side] || VB_TEAMS[0];
    ctx.fillStyle = 'rgba(8,12,28,0.75)';
    vbaRound(ctx, x - 2, y - 2, w + 4, 12, 6); ctx.fill();
    const segs = 5;
    const gap = 3;
    const sw = (w - gap * (segs - 1)) / segs;
    for (let i = 0; i < segs; i += 1) {
        const idx = align === 'left' ? i : segs - 1 - i;
        const fill = vbClamp(value / 20 - idx, 0, 1);
        const sx = x + i * (sw + gap);
        ctx.fillStyle = 'rgba(255,255,255,0.1)';
        vbaRound(ctx, sx, y, sw, 8, 3); ctx.fill();
        if (fill > 0) {
            const g = ctx.createLinearGradient(sx, 0, sx + sw, 0);
            g.addColorStop(0, full ? '#fde047' : team.light);
            g.addColorStop(1, full ? '#fb923c' : team.color);
            ctx.fillStyle = g;
            const fw = sw * fill;
            vbaRound(ctx, align === 'left' ? sx : sx + sw - fw, y, fw, 8, 3); ctx.fill();
        }
    }
    if (full) {
        ctx.shadowColor = '#fb923c';
        ctx.shadowBlur = 12 + Math.sin(t * 10) * 6;
        ctx.strokeStyle = 'rgba(253,224,71,0.9)'; ctx.lineWidth = 1.5;
        vbaRound(ctx, x - 2, y - 2, w + 4, 12, 6); ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.font = VBA.font(900, 10);
        ctx.textAlign = align === 'left' ? 'left' : 'right';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = Math.sin(t * 8) > -0.3 ? '#fde047' : '#fb923c';
        ctx.fillText('大招 READY・空中 扣+跳', align === 'left' ? x : x + w, y + 20);
    }
}

function vbaHud(ctx, s, t) {
    if (s.coop) { vbaCoopHud(ctx, s, t); return; }
    const cx = VB.W / 2;
    const top = 12;
    // plates
    [0, 1].forEach((side) => {
        const team = VB_TEAMS[side];
        const dir = side === 0 ? -1 : 1;
        const x0 = side === 0 ? cx - 214 : cx + 34;
        const g = ctx.createLinearGradient(x0, 0, x0 + 180, 0);
        g.addColorStop(side === 0 ? 0 : 1, `${team.dark}ee`);
        g.addColorStop(side === 0 ? 1 : 0, `${team.color}ee`);
        ctx.fillStyle = g;
        ctx.beginPath();
        if (side === 0) { ctx.moveTo(x0 + 16, top); ctx.lineTo(x0 + 180, top); ctx.lineTo(x0 + 180, top + 52); ctx.lineTo(x0, top + 52); } else { ctx.moveTo(x0, top); ctx.lineTo(x0 + 164, top); ctx.lineTo(x0 + 180, top + 52); ctx.lineTo(x0, top + 52); }
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.fillRect(x0 + (side === 0 ? 10 : 0), top, 170, 3);
        ctx.font = VBA.font(900, 15);
        ctx.textAlign = side === 0 ? 'left' : 'right';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(team.name, side === 0 ? x0 + 24 : x0 + 156, top + 18);
        // touch pips
        for (let i = 0; i < 3; i += 1) {
            const on = i < (s.touches?.[side] || 0) && s.lastTeam === side;
            ctx.fillStyle = on ? '#fde047' : 'rgba(255,255,255,0.28)';
            ctx.beginPath(); ctx.arc((side === 0 ? x0 + 28 : x0 + 152) - dir * 0 + (side === 0 ? i * 12 : -i * 12), top + 38, 3.5, 0, Math.PI * 2); ctx.fill();
        }
        if (s.servingTeam === side && s.phase !== 'over') {
            const art = vbaBallArt();
            ctx.save();
            ctx.translate(side === 0 ? x0 + 76 : x0 + 104, top + 38);
            ctx.scale(6, 6);
            art.panels.forEach(([path, color]) => { ctx.fillStyle = color; ctx.fill(path); });
            ctx.restore();
        }
        // score
        const sx = side === 0 ? x0 + 150 : x0 + 30;
        const bump = Math.max(0, 1 - (s.t - (s.scoreAt?.[side] ?? -9)) / 0.4);
        ctx.save();
        ctx.translate(sx, top + 28);
        ctx.scale(1 + bump * 0.35, 1 + bump * 0.35);
        vbaText(ctx, String(s.score?.[side] ?? 0), 0, 0, 34, ['#ffffff', '#e2e8f0'], 'rgba(8,12,28,0.6)');
        ctx.restore();
        vbaEnergy(ctx, side === 0 ? x0 + 30 : x0 + 30, top + 60, 120, s.energy?.[side] || 0, side, t, side === 0 ? 'left' : 'right');
    });
    // center badge
    ctx.fillStyle = 'rgba(8,12,28,0.92)';
    vbaRound(ctx, cx - 34, top - 2, 68, 56, 12); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.15)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.font = VBA.font(800, 10);
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'center';
    ctx.fillText('先到', cx, top + 14);
    vbaText(ctx, String(s.target || 11), cx, top + 34, 20, '#fde047', 'rgba(8,12,28,0.6)');
    const [a, b] = s.score || [0, 0];
    const tgt = s.target || 11;
    if (s.phase !== 'over' && Math.max(a, b) >= tgt - 1 && Math.abs(a - b) >= 1) {
        ctx.font = VBA.font(900, 11);
        ctx.fillStyle = Math.sin(t * 6) > 0 ? '#fca5a5' : '#fde047';
        ctx.fillText('賽末點', cx, top + 66);
    }
}

function vbaCoopHud(ctx, s, t) {
    const c = s.coop;
    const cx = VB.W / 2;
    const top = 12;
    ctx.fillStyle = 'rgba(8,12,28,0.82)';
    vbaRound(ctx, cx - 170, top, 340, 58, 16); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.lineWidth = 1; ctx.stroke();
    // timer ring
    const frac = vbClamp(c.time / VB_COOP_SECONDS, 0, 1);
    const tx = cx - 138;
    const ty = top + 29;
    ctx.strokeStyle = 'rgba(255,255,255,0.15)'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(tx, ty, 19, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = c.time < 15 ? '#ef4444' : '#22c55e';
    ctx.beginPath(); ctx.arc(tx, ty, 19, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac); ctx.stroke();
    const sec = Math.max(0, Math.ceil(c.time));
    vbaText(ctx, String(sec), tx, ty + 1, 15, c.time < 15 && Math.sin(t * 8) > 0 ? '#fca5a5' : '#ffffff', 'rgba(0,0,0,0)');
    ctx.font = VBA.font(800, 10); ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'center';
    ctx.fillText('分數', cx, top + 12);
    const bump = Math.max(0, 1 - (s.t - (s.coopAt ?? -9)) / 0.4);
    ctx.save(); ctx.translate(cx, top + 36); ctx.scale(1 + bump * 0.25, 1 + bump * 0.25);
    vbaText(ctx, String(c.score), 0, 0, 30, ['#fef08a', '#f59e0b'], 'rgba(8,12,28,0.7)');
    ctx.restore();
    ctx.textAlign = 'right';
    ctx.font = VBA.font(900, 14);
    ctx.fillStyle = c.streak >= 2 ? '#fb923c' : '#e2e8f0';
    ctx.fillText(c.streak >= 2 ? `🔥 ×${(1 + Math.min(c.streak, 4) * 0.25)}` : `訂單 ${c.done}`, cx + 150, top + 22);
    vbaEnergy(ctx, cx + 56, top + 38, 94, s.energy?.[0] || 0, 0, t, 'left');
}

function vbaMessage(ctx, s, t) {
    if (!s.msg || s.phase === 'over') return;
    const age = s.t - s.msg.t;
    if (age > 1.6) return;
    const slide = age < 0.18 ? 1 - age / 0.18 : age > 1.3 ? (age - 1.3) / 0.3 : 0;
    const y = 168;
    ctx.save();
    ctx.globalAlpha = 1 - Math.max(0, (age - 1.3) / 0.3);
    ctx.translate(slide * (age > 1.3 ? -VB.W : VB.W) * 0.6, 0);
    const g = ctx.createLinearGradient(0, 0, VB.W, 0);
    g.addColorStop(0, 'rgba(8,12,28,0)');
    g.addColorStop(0.25, 'rgba(8,12,28,0.78)');
    g.addColorStop(0.75, 'rgba(8,12,28,0.78)');
    g.addColorStop(1, 'rgba(8,12,28,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, y - 30, VB.W, 60);
    ctx.fillStyle = s.msg.color || '#fff';
    ctx.fillRect(VB.W * 0.25, y - 30, VB.W * 0.5, 3);
    ctx.fillRect(VB.W * 0.25, y + 27, VB.W * 0.5, 3);
    vbaText(ctx, s.msg.text, VB.W / 2, y, 34, ['#ffffff', s.msg.color || '#fff']);
    ctx.restore();
}

function vbaCutIn(ctx, t) {
    const cut = vbArt.cut;
    if (!cut) return;
    const age = performance.now() / 1000 - cut.t0;
    if (age > 1.3) { vbArt.cut = null; return; }
    const enter = Math.min(1, age / 0.16);
    const leave = age > 1.05 ? (age - 1.05) / 0.25 : 0;
    const dir = cut.side === 1 ? -1 : 1;
    const y = 258;
    ctx.save();
    ctx.globalAlpha = 1 - leave;
    ctx.translate((1 - enter) * -dir * VB.W + leave * dir * VB.W, 0);
    ctx.translate(VB.W / 2, y);
    ctx.rotate(-0.08 * dir);
    const team = VB_TEAMS[cut.side] || VB_TEAMS[0];
    const g = ctx.createLinearGradient(-VB.W / 2, 0, VB.W / 2, 0);
    g.addColorStop(0, `${team.dark}00`);
    g.addColorStop(0.2, `${team.dark}f0`);
    g.addColorStop(0.8, `${team.color}f0`);
    g.addColorStop(1, `${team.color}00`);
    ctx.fillStyle = g;
    ctx.fillRect(-VB.W * 0.7, -54, VB.W * 1.4, 108);
    // speed lines
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 14; i += 1) {
        const ly = -48 + ((i * 37) % 96);
        const lx = ((i * 173 + age * 1600 * dir) % (VB.W * 1.2)) - VB.W * 0.6;
        ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + 80 * dir, ly); ctx.stroke();
    }
    ctx.fillStyle = cut.color;
    ctx.fillRect(-VB.W * 0.7, -56, VB.W * 1.4, 4);
    ctx.fillRect(-VB.W * 0.7, 52, VB.W * 1.4, 4);
    if (cut.kind === 'secret') vbaText(ctx, '隱藏招式', 0, -32, 14, '#fbcfe8');
    const zoom = 1 + Math.max(0, 0.3 - age) * 1.2;
    ctx.scale(zoom, zoom);
    vbaText(ctx, cut.text, 0, 4, 58, ['#ffffff', cut.color], 'rgba(8,12,28,0.95)');
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = 1 - leave;
    vbaText(ctx, cut.who || '', VB.W / 2 + (1 - enter) * dir * 300, y + 46, 15, '#ffffff');
    ctx.restore();
}

function vbaOver(ctx, s, t) {
    if (s.phase !== 'over') return;
    const age = s.phaseT || 0;
    const k = Math.min(1, age / 0.4);
    ctx.fillStyle = `rgba(6,9,22,${0.55 * k})`;
    ctx.fillRect(0, 0, VB.W, VB.H);
    ctx.save();
    ctx.globalAlpha = k;
    ctx.translate(VB.W / 2, 250);
    ctx.scale(0.85 + 0.15 * k, 0.85 + 0.15 * k);
    const W = 460;
    const H = 260;
    ctx.fillStyle = 'rgba(12,18,40,0.96)';
    vbaRound(ctx, -W / 2, -H / 2, W, H, 22); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.lineWidth = 1.5; ctx.stroke();
    if (s.coop) {
        const stars = s.coop.stars || 0;
        vbaText(ctx, '時間到！', 0, -90, 30, ['#ffffff', '#fde047']);
        for (let i = 0; i < 3; i += 1) {
            const on = i < stars;
            const pop = Math.max(0, Math.min(1, (age - 0.4 - i * 0.25) / 0.2));
            ctx.save(); ctx.translate(-70 + i * 70, -36); ctx.scale(on ? 0.6 + pop * 0.4 : 0.8, on ? 0.6 + pop * 0.4 : 0.8);
            vbaStar(ctx, 0, 0, 26, on && pop > 0 ? '#fde047' : 'rgba(255,255,255,0.15)');
            ctx.restore();
        }
        vbaText(ctx, String(s.coop.score), 0, 28, 46, ['#fef08a', '#f59e0b']);
        ctx.font = VBA.font(700, 14); ctx.fillStyle = '#cbd5e1'; ctx.textAlign = 'center';
        ctx.fillText(`完成 ${s.coop.done} 張訂單`, 0, 62);
    } else {
        const w = s.winner >= 0 ? s.winner : (s.score[0] > s.score[1] ? 0 : 1);
        vbaText(ctx, `${VB_TEAMS[w].name}獲勝！`, 0, -86, 34, ['#ffffff', VB_TEAMS[w].light]);
        vbaText(ctx, `${s.score[0]}  :  ${s.score[1]}`, 0, -36, 40, '#ffffff');
        const mvp = (s.players || []).reduce((best, p) => ((p.style || 0) > (best?.style || 0) ? p : best), null);
        if (mvp && mvp.style > 0) {
            ctx.font = VBA.font(800, 12); ctx.fillStyle = '#fde047'; ctx.textAlign = 'center';
            ctx.fillText('MVP', 0, 6);
            vbaText(ctx, `${mvp.name}・精彩分 ${mvp.style}`, 0, 28, 18, '#ffffff');
        }
    }
    const note = vb.boardNote;
    if (note) {
        ctx.font = VBA.font(900, 15); ctx.textAlign = 'center';
        ctx.fillStyle = Math.sin(t * 5) > -0.2 ? '#86efac' : '#bbf7d0';
        ctx.fillText(note, 0, 98);
    }
    ctx.restore();
}

function vbaStar(ctx, x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < 10; i += 1) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rr = i % 2 ? r * 0.45 : r;
        ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(8,12,28,0.6)'; ctx.lineWidth = 2; ctx.stroke();
}

// ---------------------------------------------------------------------------------- frame

// Paint one picture of state ``s`` on ``canvas`` (the stage, or the lobby's demo).
function vbDraw(s, dt, canvas = document.getElementById('game-canvas'), opts = {}) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const scale = canvas.width / VB.W;
    const t = performance.now() / 1000;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const shake = s.shake > 0 ? s.shake * 20 : 0;
    ctx.save();
    if (shake) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    const punch = s.flash && s.t - s.flash < 0.3 ? 1 + (0.3 - (s.t - s.flash)) * 0.12 : 1;
    if (punch > 1) { ctx.translate(s.ball.x, s.ball.y); ctx.scale(punch, punch); ctx.translate(-s.ball.x, -s.ball.y); }
    ctx.drawImage(vbaBackground(), 0, 0, VB.W, VB.H);
    vbaLed(ctx, t);
    vbaCrowd(ctx, s, t);
    if (s.coop) { vbaOrders(ctx, s, t); vbaMachine(ctx, t); }
    // reflections on the glossy floor
    ctx.save();
    ctx.beginPath(); ctx.rect(0, VB.FLOOR + 2, VB.W, VB.H - VB.FLOOR); ctx.clip();
    ctx.globalAlpha = 0.07;
    ctx.translate(0, VB.FLOOR * 2 + 6);
    ctx.scale(1, -1);
    (s.players || []).forEach((p) => vbaPlayer(ctx, p, s, false, t));
    ctx.restore();
    const meId = opts.meId;
    const players = [...(s.players || [])].sort((a, b) => (a.ctrl === 'cpu') - (b.ctrl === 'cpu'));
    // the net goes between the two sides; draw the far side first
    players.filter((p) => p.side === 0).forEach((p) => vbaPlayer(ctx, p, s, p.id === meId, t));
    vbaNet(ctx);
    players.filter((p) => p.side === 1).forEach((p) => vbaPlayer(ctx, p, s, p.id === meId, t));
    vbaBall(ctx, s, t);
    vbaParticles(ctx, dt);
    vbaPops(ctx, s);
    ctx.restore();
    if (opts.demo) return;
    // flash
    const flashAge = t - vbArt.flashAt;
    if (flashAge < 0.25) {
        ctx.fillStyle = vbArt.flashColor;
        ctx.globalAlpha = (1 - flashAge / 0.25) * 0.45;
        ctx.fillRect(0, 0, VB.W, VB.H);
        ctx.globalAlpha = 1;
    }
    // vignette
    const vig = ctx.createRadialGradient(VB.W / 2, VB.H / 2, VB.H * 0.45, VB.W / 2, VB.H / 2, VB.W * 0.7);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.35)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, VB.W, VB.H);
    vbaHud(ctx, s, t);
    vbaMessage(ctx, s, t);
    vbaCutIn(ctx, t);
    vbaOver(ctx, s, t);
    if (vb.paused && vb.role !== 'guest') vbaOverlay(ctx, '暫停中', 'Esc 或按「繼續」');
    if (vb.role === 'guest' && s.paused) vbaOverlay(ctx, '房主暫停了', '');
}

function vbaOverlay(ctx, text, sub) {
    ctx.fillStyle = 'rgba(6,9,22,0.55)';
    ctx.fillRect(0, 0, VB.W, VB.H);
    vbaText(ctx, text, VB.W / 2, VB.H / 2 - 10, 44, ['#ffffff', '#cbd5e1']);
    if (sub) { ctx.font = VBA.font(700, 14); ctx.fillStyle = '#cbd5e1'; ctx.textAlign = 'center'; ctx.fillText(sub, VB.W / 2, VB.H / 2 + 30); }
}
