/* Grim Colony — sci-fi idle base builder. Plain Canvas + DOM, no build step. */
'use strict';
(() => {
const VERSION = '0.1.0';
const SAVE_KEY = 'grimColony.save.v1';
const COLS = 5, ROWS = 7;
const CC_IDX = 3 * COLS + 2;          // command center sits in the middle
const OFFLINE_CAP = 8 * 3600;          // max offline earnings: 8 hours

// ---------------------------------------------------------------- buildings
const TYPES = {
  cc:       { name: 'Command Center', desc: 'Heart of the colony. Tap it to mine ore by hand. Upgrades add storage, power and tap strength.' },
  mine:     { name: 'Ore Mine',      desc: 'Drills ore out of the asteroid.',                cost: { ore: 10 },              grow: 1.4 },
  solar:    { name: 'Solar Array',   desc: 'Generates power for your buildings.',             cost: { ore: 15 },              grow: 1.4 },
  refinery: { name: 'Refinery',      desc: 'Refines ore into credits.',                      cost: { ore: 50 },              grow: 1.5 },
  depot:    { name: 'Storage Depot', desc: 'Raises how much ore and credits you can store.', cost: { ore: 40, credits: 15 }, grow: 1.5 },
  habitat:  { name: 'Habitat',       desc: 'Houses colonists. Each colonist adds +5% to all production.', cost: { ore: 100, credits: 40 }, grow: 1.6 },
};
const BUILD_ORDER = ['mine', 'solar', 'refinery', 'depot', 'habitat'];

// Output doubles at level 10 and again at 25; power use grows only linearly.
const mult = L => L * (L >= 10 ? 2 : 1) * (L >= 25 ? 2 : 1);
function stats(type, L) {
  const m = mult(L);
  switch (type) {
    case 'cc':       return { ore: 0.2 * L, power: 2 + L, oreCap: 50 + 50 * L, crCap: 50 * L, tap: L };
    case 'mine':     return { ore: 1 * m, power: -1 * L };
    case 'solar':    return { power: 3 * m };
    case 'refinery': return { oreUse: 2 * m, credits: 1 * m, power: -2 * L };
    case 'depot':    return { oreCap: 200 * L, crCap: 100 * L };
    case 'habitat':  return { col: 2 * L, power: -1 * L };
  }
  return {};
}
function buildCost(type) {
  const t = TYPES[type], n = count(type), out = {};
  for (const k in t.cost) out[k] = Math.round(t.cost[k] * Math.pow(t.grow, n));
  return out;
}
function upgradeCost(type, L) {
  if (type === 'cc') {
    const c = { ore: Math.round(40 * Math.pow(2, L - 1)) };
    if (L >= 2) c.credits = Math.round(25 * Math.pow(2, L - 2));
    return c;
  }
  const t = TYPES[type], out = {};
  for (const k in t.cost) out[k] = Math.round(t.cost[k] * Math.pow(1.6, L));
  return out;
}
const expandCost = () => ({ credits: Math.round(20 * Math.pow(1.5, S.stats.expands)) });

// ---------------------------------------------------------------- state
let S;          // saved state
let R = {};     // derived rates, recalculated when buildings change
function freshState() {
  const tiles = [];
  for (let i = 0; i < COLS * ROWS; i++) {
    const c = i % COLS, r = (i / COLS) | 0;
    tiles.push({ u: Math.abs(c - 2) <= 1 && Math.abs(r - 3) <= 1, b: null, l: 0 });
  }
  tiles[CC_IDX] = { u: true, b: 'cc', l: 1 };
  return {
    v: 1, t: Date.now(), ore: 0, credits: 0, tiles,
    stats: { taps: 0, credits: 0, expands: 0, built: 0 },
    goal: 0, sound: true, haptics: true,
  };
}
function load() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      if (d && d.v === 1 && Array.isArray(d.tiles) && d.tiles.length === COLS * ROWS) {
        const f = freshState();
        return Object.assign(f, d, { stats: Object.assign(f.stats, d.stats) });
      }
    }
  } catch (e) { console.warn('save load failed', e); }
  return freshState();
}
function save() {
  S.t = Date.now();
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(S)); } catch (e) { /* storage full or blocked */ }
}

const count = type => S.tiles.reduce((n, t) => n + (t.b === type ? 1 : 0), 0);
const maxLevel = (excludeCC) => S.tiles.reduce((m, t) => (t.b && !(excludeCC && t.b === 'cc')) ? Math.max(m, t.l) : m, 0);

function recalc() {
  let supply = 0, demand = 0, ore = 0, oreUse = 0, credits = 0, col = 0, oreCap = 0, crCap = 0, tap = 1;
  for (const t of S.tiles) {
    if (!t.b) continue;
    const s = stats(t.b, t.l);
    if (s.power > 0) supply += s.power; else if (s.power < 0) demand -= s.power;
    ore += s.ore || 0; oreUse += s.oreUse || 0; credits += s.credits || 0; col += s.col || 0;
    oreCap += s.oreCap || 0; crCap += s.crCap || 0;
    if (s.tap) tap = s.tap;
  }
  const eff = demand > 0 ? Math.min(1, supply / demand) : 1;
  const bonus = 1 + 0.05 * col;
  R = {
    supply, demand, eff, bonus, col, oreCap, crCap,
    oreGross: ore * eff * bonus, oreUse: oreUse * eff, credits: credits * eff * bonus,
    tap: tap,
  };
  R.ore = R.oreGross - R.oreUse;   // net ore per second (display)
}
function canAfford(cost) {
  return (cost.ore || 0) <= S.ore + 1e-9 && (cost.credits || 0) <= S.credits + 1e-9;
}
function overCap(cost) {
  return (cost.ore || 0) > R.oreCap || (cost.credits || 0) > R.crCap;
}
function pay(cost) { S.ore -= cost.ore || 0; S.credits -= cost.credits || 0; }
function gain(res, amt) {           // add, respecting storage cap (never reduces)
  const cap = res === 'ore' ? R.oreCap : R.crCap;
  S[res] = Math.max(S[res], Math.min(cap, S[res] + amt));
}

// one simulation step of dt seconds; returns what was produced
function sim(dt) {
  const before = { ore: S.ore, credits: S.credits };
  gain('ore', R.oreGross * dt);
  const want = R.oreUse * dt;
  if (want > 0) {
    const used = Math.min(want, S.ore);
    S.ore -= used;
    const made = R.credits * dt * (used / want);
    gain('credits', made);
    S.stats.credits += Math.max(0, S.credits - before.credits);
  }
  return { ore: S.ore - before.ore, credits: S.credits - before.credits };
}
function simLong(seconds) {
  const tot = { ore: 0, credits: 0 };
  const steps = Math.ceil(seconds / 5);
  const dt = seconds / steps;
  const o0 = S.ore, c0 = S.credits;
  for (let i = 0; i < steps; i++) sim(dt);
  tot.ore = S.ore - o0; tot.credits = S.credits - c0;
  return tot;
}

// ---------------------------------------------------------------- goals
const GOALS = [
  { text: 'Tap the Command Center 10 times', p: () => [S.stats.taps, 10], reward: { ore: 10 } },
  { text: 'Build an Ore Mine (tap an empty tile)', p: () => [count('mine'), 1], reward: { ore: 10 } },
  { text: 'Build a Solar Array', p: () => [count('solar'), 1], reward: { ore: 15 } },
  { text: 'Own 3 Ore Mines', p: () => [count('mine'), 3], reward: { ore: 30 } },
  { text: 'Build a Refinery', p: () => [count('refinery'), 1], reward: { ore: 40 } },
  { text: 'Earn 50 credits', p: () => [Math.floor(S.stats.credits), 50], reward: { credits: 20 } },
  { text: 'Upgrade the Command Center to level 3', p: () => [S.tiles[CC_IDX].l, 3], reward: { ore: 80 } },
  { text: 'Build a Storage Depot', p: () => [count('depot'), 1], reward: { credits: 25 } },
  { text: 'Expand onto a new tile', p: () => [S.stats.expands, 1], reward: { credits: 30 } },
  { text: 'Build a Habitat', p: () => [count('habitat'), 1], reward: { ore: 150 } },
  { text: 'Upgrade any building to level 5', p: () => [maxLevel(true), 5], reward: { credits: 80 } },
  { text: 'Reach 10 colonists', p: () => [R.col, 10], reward: { ore: 400 } },
  { text: 'Produce 25 ore per second', p: () => [Math.floor(R.oreGross), 25], reward: { credits: 200 } },
  { text: 'Get a building to level 10 (double output!)', p: () => [maxLevel(true), 10], reward: { ore: 1500 } },
  { text: 'Command Center level 8', p: () => [S.tiles[CC_IDX].l, 8], reward: { credits: 1000 } },
];
function checkGoal() {
  const g = GOALS[S.goal];
  if (!g) return;
  const [a, b] = g.p();
  if (a >= b) {
    for (const k in g.reward) gain(k, g.reward[k]);
    toast(`Goal complete! +${fmtCost(g.reward, true)}`);
    sfx.goal(); buzz(30);
    S.goal++;
    save();
  }
}
function renderGoal() {
  const el = document.getElementById('goal');
  const g = GOALS[S.goal];
  if (!g) {
    el.querySelector('.gt').textContent = 'Colony established! More goals coming soon.';
    el.querySelector('.gp').textContent = '';
    el.classList.add('done');
    return;
  }
  const [a, b] = g.p();
  el.querySelector('.gt').textContent = g.text;
  el.querySelector('.gp').textContent = `${fmt(Math.min(a, b))}/${fmt(b)}`;
}

// ---------------------------------------------------------------- formatting
function fmt(n) {
  if (!isFinite(n)) return '0';
  const a = Math.abs(n);
  if (a < 10 && a % 1 > 0.05) return n.toFixed(1);
  if (a < 1000) return String(Math.floor(n));
  const u = ['K', 'M', 'B', 'T', 'Qa', 'Qi'];
  let i = -1, v = a;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
  return (n < 0 ? '-' : '') + (v < 99.95 ? v.toFixed(1) : Math.floor(v)) + u[i];
}
function fmtCost(c, plain) {
  const parts = [];
  if (c.ore) parts.push(plain ? `${fmt(c.ore)} ore` : `<span class="c-ore">${fmt(c.ore)} ore</span>`);
  if (c.credits) parts.push(plain ? `${fmt(c.credits)} credits` : `<span class="c-cr">${fmt(c.credits)} cr</span>`);
  return parts.join(plain ? ', ' : ' · ') || 'free';
}
function fmtTime(s) {
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m` : `${s}s`;
}

// ---------------------------------------------------------------- sound & haptics
let actx = null;
function initAudio() {
  if (actx) return;
  try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { actx = null; }
}
function tone(freq, dur, type = 'sine', vol = 0.12, slide = 0, delay = 0) {
  if (!actx || !S.sound) return;
  const t0 = actx.currentTime + delay;
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(actx.destination);
  o.start(t0); o.stop(t0 + dur + 0.02);
}
const sfx = {
  tap:     () => tone(520 + Math.random() * 120, 0.07, 'triangle', 0.08, 200),
  select:  () => tone(700, 0.05, 'sine', 0.05),
  build:   () => { tone(180, 0.18, 'square', 0.07, -80); tone(360, 0.15, 'triangle', 0.07, 0, 0.08); },
  upgrade: () => { tone(440, 0.1, 'triangle', 0.08); tone(660, 0.1, 'triangle', 0.08, 0, 0.08); tone(880, 0.16, 'triangle', 0.08, 0, 0.16); },
  goal:    () => { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.18, 'sine', 0.08, 0, i * 0.09)); },
  no:      () => tone(140, 0.15, 'sawtooth', 0.05, -40),
};
let userActed = false;
document.addEventListener('pointerdown', () => { userActed = true; }, { capture: true });
function buzz(ms) { if (userActed && S.haptics && navigator.vibrate) try { navigator.vibrate(ms); } catch (e) {} }

// ---------------------------------------------------------------- canvas & layout
const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
let W = 0, H = 0, DPR = 1, T = 60, OX = 0, OY = 0;
let stars = null;
function resize() {
  const r = cv.getBoundingClientRect();
  DPR = Math.min(window.devicePixelRatio || 1, 2);    // cap for speed
  W = Math.max(1, r.width); H = Math.max(1, r.height);
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
  T = Math.floor(Math.min((W - 12) / COLS, (H - 12) / ROWS));
  OX = Math.round((W - T * COLS) / 2); OY = Math.round((H - T * ROWS) / 2);
  buildStars();
}
function buildStars() {
  stars = document.createElement('canvas');
  stars.width = cv.width; stars.height = cv.height;
  const g = stars.getContext('2d');
  const grd = g.createRadialGradient(stars.width / 2, stars.height / 2, 0, stars.width / 2, stars.height / 2, stars.height * 0.7);
  grd.addColorStop(0, '#0d1630'); grd.addColorStop(1, '#05070f');
  g.fillStyle = grd; g.fillRect(0, 0, stars.width, stars.height);
  const rnd = mulberry(7);
  for (let i = 0; i < 160; i++) {
    const a = 0.2 + rnd() * 0.7;
    g.fillStyle = `rgba(${200 + rnd() * 55 | 0},${210 + rnd() * 45 | 0},255,${a})`;
    const s = (rnd() < 0.9 ? 1 : 2) * DPR;
    g.fillRect(rnd() * stars.width, rnd() * stars.height, s, s);
  }
}
function mulberry(a) {
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const tileXY = i => [OX + (i % COLS) * T, OY + ((i / COLS) | 0) * T];
function isFrontier(i) {
  if (S.tiles[i].u) return false;
  const c = i % COLS, r = (i / COLS) | 0;
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dc, dr]) => {
    const cc = c + dc, rr = r + dr;
    return cc >= 0 && cc < COLS && rr >= 0 && rr < ROWS && S.tiles[rr * COLS + cc].u;
  });
}

// ---------------------------------------------------------------- drawing
let time = 0;
let selected = -1;
let ccPop = 0;
const floaters = [];
const puffs = [];

function rr(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
function drawGround(g, i, x, y) {
  const p = 2;
  const grd = g.createLinearGradient(x, y, x + T, y + T);
  grd.addColorStop(0, '#3b3532'); grd.addColorStop(1, '#25211f');
  g.fillStyle = grd; rr(g, x + p, y + p, T - 2 * p, T - 2 * p, T * 0.14); g.fill();
  g.strokeStyle = 'rgba(255,220,190,0.08)'; g.lineWidth = 1; g.stroke();
  const rnd = mulberry(i * 31 + 3);
  for (let k = 0; k < 3; k++) {          // little craters
    const cx = x + T * (0.2 + rnd() * 0.6), cy = y + T * (0.2 + rnd() * 0.6), cr = T * (0.04 + rnd() * 0.06);
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.beginPath(); g.arc(cx, cy, cr, 0, 7); g.fill();
    g.fillStyle = 'rgba(255,230,200,0.06)'; g.beginPath(); g.arc(cx - cr * 0.3, cy - cr * 0.3, cr * 0.6, 0, 7); g.fill();
  }
}

// Draws a building centered in a box at (x,y) of size s. `live` adds animation.
function drawBuilding(g, type, x, y, s, live, L) {
  const cx = x + s / 2, cy = y + s / 2, u = s / 100;
  const tt = live ? time : 0;
  const run = live ? R.eff : 1;
  g.save();
  g.lineJoin = 'round'; g.lineCap = 'round';
  switch (type) {
    case 'cc': {
      const pop = live ? 1 + ccPop * 0.08 : 1;
      g.translate(cx, cy); g.scale(pop, pop); g.translate(-cx, -cy);
      g.fillStyle = '#16202f'; g.beginPath(); g.ellipse(cx, cy + 22 * u, 42 * u, 16 * u, 0, 0, 7); g.fill();
      g.strokeStyle = '#4fd1ff'; g.lineWidth = 2 * u; g.globalAlpha = 0.5 + 0.3 * Math.sin(tt * 2); g.stroke(); g.globalAlpha = 1;
      g.strokeStyle = '#9aa7bd'; g.lineWidth = 2.5 * u;
      g.beginPath(); g.moveTo(cx + 10 * u, cy - 18 * u); g.lineTo(cx + 18 * u, cy - 40 * u); g.stroke();
      g.fillStyle = (Math.sin(tt * 4) > 0 || !live) ? '#ff5a5a' : '#5a1a1a';
      g.beginPath(); g.arc(cx + 18 * u, cy - 41 * u, 3.5 * u, 0, 7); g.fill();
      const dg = g.createLinearGradient(cx, cy - 30 * u, cx, cy + 20 * u);
      dg.addColorStop(0, '#bff1ff'); dg.addColorStop(1, '#1d5f86');
      g.fillStyle = dg; g.beginPath(); g.arc(cx, cy + 18 * u, 32 * u, Math.PI, 0); g.closePath(); g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1.5 * u;
      g.beginPath(); g.arc(cx, cy + 18 * u, 22 * u, Math.PI * 1.15, Math.PI * 1.45); g.stroke();
      g.fillStyle = '#0b2233'; rr(g, cx - 7 * u, cy + 4 * u, 14 * u, 14 * u, 3 * u); g.fill();
      break;
    }
    case 'mine': {
      g.fillStyle = '#2b2f3a'; rr(g, cx - 30 * u, cy + 10 * u, 60 * u, 22 * u, 4 * u); g.fill();
      g.strokeStyle = '#8b93a5'; g.lineWidth = 4 * u;
      g.beginPath(); g.moveTo(cx - 22 * u, cy + 12 * u); g.lineTo(cx, cy - 32 * u); g.lineTo(cx + 22 * u, cy + 12 * u); g.stroke();
      g.lineWidth = 2 * u; g.beginPath(); g.moveTo(cx - 12 * u, cy - 8 * u); g.lineTo(cx + 12 * u, cy - 8 * u); g.stroke();
      // spinning drill wheel
      g.save(); g.translate(cx, cy - 26 * u); g.rotate(tt * 3 * run);
      g.fillStyle = '#f2a65a';
      for (let k = 0; k < 6; k++) { g.rotate(Math.PI / 3); g.fillRect(-2.5 * u, -13 * u, 5 * u, 8 * u); }
      g.beginPath(); g.arc(0, 0, 8 * u, 0, 7); g.fill();
      g.fillStyle = '#5a3a1a'; g.beginPath(); g.arc(0, 0, 3 * u, 0, 7); g.fill();
      g.restore();
      g.fillStyle = '#f2a65a';
      [[-18, 26], [-10, 28], [16, 27], [22, 24]].forEach(([dx, dy]) => { g.beginPath(); g.arc(cx + dx * u, cy + dy * u, 3.5 * u, 0, 7); g.fill(); });
      break;
    }
    case 'solar': {
      g.strokeStyle = '#8b93a5'; g.lineWidth = 3 * u;
      g.beginPath(); g.moveTo(cx, cy + 6 * u); g.lineTo(cx, cy + 30 * u); g.stroke();
      g.fillStyle = '#2b2f3a'; rr(g, cx - 14 * u, cy + 26 * u, 28 * u, 7 * u, 2 * u); g.fill();
      for (const side of [-1, 1]) {
        const px = cx + side * 21 * u;
        g.save(); g.translate(px, cy - 4 * u); g.transform(1, 0, -0.25, 1, 0, 0);
        const pg = g.createLinearGradient(0, -24 * u, 0, 24 * u);
        pg.addColorStop(0, '#3a7bd5'); pg.addColorStop(1, '#173a78');
        g.fillStyle = pg; g.fillRect(-17 * u, -24 * u, 34 * u, 46 * u);
        g.strokeStyle = 'rgba(180,220,255,0.35)'; g.lineWidth = 1 * u;
        for (let k = 1; k < 4; k++) { g.beginPath(); g.moveTo(-17 * u, -24 * u + k * 11.5 * u); g.lineTo(17 * u, -24 * u + k * 11.5 * u); g.stroke(); }
        g.beginPath(); g.moveTo(0, -24 * u); g.lineTo(0, 22 * u); g.stroke();
        if (live) {    // shimmer sweep
          const sy = ((tt * 0.5 + side * 0.25) % 1.6 - 0.3) * 46 * u - 24 * u;
          g.fillStyle = 'rgba(255,255,255,0.18)';
          g.fillRect(-17 * u, Math.max(-24 * u, sy), 34 * u, Math.max(0, Math.min(6 * u, 22 * u - sy)));
        }
        g.restore();
      }
      break;
    }
    case 'refinery': {
      g.fillStyle = '#2b2f3a'; rr(g, cx - 34 * u, cy + 14 * u, 68 * u, 18 * u, 4 * u); g.fill();
      g.fillStyle = '#6b5446'; g.fillRect(cx + 10 * u, cy - 34 * u, 10 * u, 48 * u);
      g.fillStyle = '#ffb35c'; g.fillRect(cx + 10 * u, cy - 34 * u, 10 * u, 4 * u);
      const tg = g.createLinearGradient(cx - 30 * u, 0, cx + 6 * u, 0);
      tg.addColorStop(0, '#7a8396'); tg.addColorStop(0.5, '#c4cad6'); tg.addColorStop(1, '#5d6577');
      g.fillStyle = tg; rr(g, cx - 30 * u, cy - 16 * u, 36 * u, 32 * u, 8 * u); g.fill();
      g.fillStyle = '#ffd54a'; g.fillRect(cx - 30 * u, cy - 2 * u, 36 * u, 4 * u);
      g.fillStyle = (live && run > 0) ? `rgba(255,170,80,${0.5 + 0.4 * Math.sin(tt * 5)})` : '#553';
      g.beginPath(); g.arc(cx - 12 * u, cy + 8 * u, 3 * u, 0, 7); g.fill();
      break;
    }
    case 'depot': {
      const box = (bx, by, w, h, c) => {
        g.fillStyle = c; rr(g, bx, by, w, h, 3 * u); g.fill();
        g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 2 * u; g.stroke();
        g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(bx + 3 * u, by + h * 0.45, w - 6 * u, 3 * u);
      };
      box(cx - 36 * u, cy + 2 * u, 34 * u, 30 * u, '#c99a3a');
      box(cx + 2 * u, cy + 2 * u, 34 * u, 30 * u, '#6d7c94');
      box(cx - 17 * u, cy - 30 * u, 34 * u, 30 * u, '#d7b24c');
      g.fillStyle = '#222'; for (let k = 0; k < 4; k++) g.fillRect(cx - 14 * u + k * 8 * u, cy - 27 * u, 4 * u, 4 * u);
      break;
    }
    case 'habitat': {
      g.fillStyle = '#2b2f3a'; rr(g, cx - 38 * u, cy + 18 * u, 76 * u, 12 * u, 4 * u); g.fill();
      const hg = g.createLinearGradient(cx, cy - 30 * u, cx, cy + 20 * u);
      hg.addColorStop(0, '#d9c4ff'); hg.addColorStop(1, '#5b3d99');
      g.fillStyle = hg; g.beginPath(); g.arc(cx - 6 * u, cy + 18 * u, 30 * u, Math.PI, 0); g.closePath(); g.fill();
      g.fillStyle = '#9b7fd6'; g.beginPath(); g.arc(cx + 26 * u, cy + 18 * u, 14 * u, Math.PI, 0); g.closePath(); g.fill();
      const lit = k => !live || Math.sin(tt * 0.7 + k * 1.9) > -0.6;
      [[-22, 4], [-10, -4], [2, 4], [24, 10]].forEach(([dx, dy], k) => {
        g.fillStyle = lit(k) ? '#ffe9a6' : '#3b2a5c'; rr(g, cx + dx * u, cy + dy * u, 6 * u, 6 * u, 1.5 * u); g.fill();
      });
      break;
    }
  }
  g.restore();
  if (L && type !== 'cc' || (L && type === 'cc' && L > 1)) {    // level badge
    const bw = (L >= 10 ? 22 : 16) * u * 1.15, bh = 16 * u * 1.15;
    g.fillStyle = L >= 10 ? '#7a5cff' : '#1b6aa0';
    rr(g, x + s - bw - 1, y + s - bh - 1, bw, bh, 4 * u); g.fill();
    g.fillStyle = '#fff'; g.font = `700 ${Math.round(11 * u * 1.15)}px system-ui,sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(L, x + s - bw / 2 - 1, y + s - bh / 2 - 0.5);
  }
}

function draw() {
  const g = ctx;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.drawImage(stars, 0, 0);
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  // faint twinkles
  for (let k = 0; k < 8; k++) {
    const a = 0.5 + 0.5 * Math.sin(time * (0.8 + k * 0.13) + k * 7);
    g.fillStyle = `rgba(180,220,255,${a * 0.5})`;
    g.fillRect((k * 97.3) % W, (k * 61.7 + 23) % H, 1.5, 1.5);
  }
  // asteroid glow behind unlocked area
  const [ccx, ccy] = tileXY(CC_IDX);
  const glow = g.createRadialGradient(ccx + T / 2, ccy + T / 2, T, ccx + T / 2, ccy + T / 2, T * 4);
  glow.addColorStop(0, 'rgba(120,90,70,0.18)'); glow.addColorStop(1, 'rgba(120,90,70,0)');
  g.fillStyle = glow; g.fillRect(0, 0, W, H);

  for (let i = 0; i < S.tiles.length; i++) {
    const t = S.tiles[i], [x, y] = tileXY(i);
    if (t.u) {
      drawGround(g, i, x, y);
      if (t.b) {
        const s = T * 0.84;
        drawBuilding(g, t.b, x + (T - s) / 2, y + (T - s) / 2, s, true, t.l);
        if (R.eff < 1 && stats(t.b, t.l).power < 0 && Math.sin(time * 5) > 0) {   // low-power warning
          g.fillStyle = '#ff6b6b'; g.font = `${Math.round(T * 0.22)}px system-ui`; g.textAlign = 'left'; g.textBaseline = 'top';
          g.fillText('⚡', x + 5, y + 4);
        }
      } else {
        g.fillStyle = 'rgba(79,209,255,0.10)';
        g.font = `300 ${Math.round(T * 0.4)}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('+', x + T / 2, y + T / 2);
      }
    } else if (isFrontier(i)) {
      g.save();
      g.setLineDash([5, 5]); g.lineDashOffset = -time * 6;
      g.strokeStyle = 'rgba(79,209,255,0.28)'; g.lineWidth = 1.5;
      rr(g, x + 4, y + 4, T - 8, T - 8, T * 0.14); g.stroke();
      g.restore();
      const c = expandCost();
      g.fillStyle = canAfford(c) ? '#ffd54a' : 'rgba(255,213,74,0.35)';
      g.font = `600 ${Math.round(T * 0.17)}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(fmt(c.credits) + ' cr', x + T / 2, y + T * 0.62);
      g.fillStyle = 'rgba(79,209,255,0.4)'; g.font = `300 ${Math.round(T * 0.3)}px system-ui`;
      g.fillText('+', x + T / 2, y + T * 0.36);
    }
  }
  // cargo drones: mine -> command center
  if (R.eff > 0) {
    let k = 0;
    for (let i = 0; i < S.tiles.length; i++) {
      if (S.tiles[i].b !== 'mine') continue;
      const [mx, my] = tileXY(i);
      const ph = (time * 0.25 * (0.5 + R.eff * 0.5) + k * 0.37) % 1;
      const f = ph < 0.5 ? ph * 2 : 2 - ph * 2;
      const e = f * f * (3 - 2 * f);
      const sx = mx + T / 2, sy = my + T / 2, ex = ccx + T / 2, ey = ccy + T / 2;
      const px = sx + (ex - sx) * e, py = sy + (ey - sy) * e - Math.sin(e * Math.PI) * T * 0.5;
      g.fillStyle = 'rgba(79,209,255,0.25)'; g.beginPath(); g.arc(px, py, 5, 0, 7); g.fill();
      g.fillStyle = ph < 0.5 ? '#f2a65a' : '#bff1ff'; g.beginPath(); g.arc(px, py, 2.2, 0, 7); g.fill();
      k++;
    }
  }
  // refinery smoke
  for (const p of puffs) {
    g.fillStyle = `rgba(200,200,210,${0.25 * (1 - p.t / p.life)})`;
    g.beginPath(); g.arc(p.x, p.y, p.r * (1 + p.t), 0, 7); g.fill();
  }
  // goal hint ring on CC
  if (S.goal === 0) {
    const a = 0.4 + 0.4 * Math.sin(time * 4);
    g.strokeStyle = `rgba(79,209,255,${a})`; g.lineWidth = 3;
    g.beginPath(); g.arc(ccx + T / 2, ccy + T / 2, T * (0.55 + 0.05 * Math.sin(time * 4)), 0, 7); g.stroke();
  }
  // selection
  if (selected >= 0) {
    const [x, y] = tileXY(selected);
    g.strokeStyle = `rgba(79,209,255,${0.7 + 0.3 * Math.sin(time * 6)})`; g.lineWidth = 2.5;
    rr(g, x + 2, y + 2, T - 4, T - 4, T * 0.14); g.stroke();
  }
  // floating numbers
  for (const f of floaters) {
    const a = 1 - f.t / 1.0;
    g.globalAlpha = Math.max(0, a);
    g.fillStyle = f.c; g.font = `800 ${Math.round(T * 0.24)}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(f.s, f.x, f.y - f.t * T * 0.8);
    g.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------- input
cv.addEventListener('pointerdown', e => {
  e.preventDefault();
  initAudio(); if (actx && actx.state === 'suspended') actx.resume();
  const r = cv.getBoundingClientRect();
  const px = e.clientX - r.left, py = e.clientY - r.top;
  const c = Math.floor((px - OX) / T), rw = Math.floor((py - OY) / T);
  if (c < 0 || c >= COLS || rw < 0 || rw >= ROWS) { closeSheet(); return; }
  const i = rw * COLS + c, t = S.tiles[i];
  if (i === CC_IDX) {
    const amt = R.tap + R.oreGross * 0.05;
    const before = S.ore;
    gain('ore', amt);
    S.stats.taps++;
    ccPop = 1;
    const got = S.ore - before;
    floaters.push({ x: px + (Math.random() - 0.5) * 16, y: py - 8, t: 0, s: got > 0 ? '+' + fmt(amt) : 'FULL', c: got > 0 ? '#f2a65a' : '#ff6b6b' });
    sfx.tap(); buzz(8);
    if (selected !== i) openTile(i);
    return;
  }
  if (!t.u && !isFrontier(i)) { closeSheet(); return; }
  sfx.select(); buzz(5);
  openTile(i);
});

// ---------------------------------------------------------------- bottom sheet
const sheetTitle = document.getElementById('sheet-title');
const sheetBody = document.getElementById('sheet-body');
const sheetClose = document.getElementById('sheet-close');
let updaters = [];

function iconCanvas(type, px) {
  const c = document.createElement('canvas');
  const d = Math.min(window.devicePixelRatio || 1, 2);
  c.width = c.height = px * d;
  const g = c.getContext('2d'); g.scale(d, d);
  drawBuilding(g, type, 0, 0, px, false, 0);
  return c;
}
function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }

function closeSheet() { selected = -1; renderHome(); }
sheetClose.addEventListener('click', () => { sfx.select(); closeSheet(); });

// swipe down on the sheet to close it
(() => {
  const sh = document.getElementById('sheet'); let y0 = null;
  sh.addEventListener('pointerdown', e => { if (e.target.closest('.sheet-body') && sheetBody.scrollTop > 0) return; y0 = e.clientY; });
  sh.addEventListener('pointerup', e => { if (y0 != null && e.clientY - y0 > 60 && selected >= 0) closeSheet(); y0 = null; });
  sh.addEventListener('pointercancel', () => { y0 = null; });
})();

function setSheet(title, closable) {
  sheetTitle.textContent = title;
  sheetClose.classList.toggle('hide', !closable);
  sheetBody.innerHTML = ''; sheetBody.scrollTop = 0; updaters = [];
}

function renderHome() {
  setSheet('Grim Colony', false);
  const h = el('div', 'help');
  h.innerHTML = `
    <p>Your colony sits on a lonely asteroid. <b>Tap the Command Center</b> (the blue dome) to mine ore by hand.</p>
    <p><b>Tap an empty tile</b> to build. <b>Tap a building</b> to upgrade it. Buildings need <b>⚡ power</b>; if demand beats supply, everything slows down.</p>
    <p>Dashed tiles at the edge can be bought with credits to grow the colony. Production keeps running while you're away (up to 8 hours).</p>`;
  sheetBody.appendChild(h);
}

function openTile(i) {
  selected = i;
  const t = S.tiles[i];
  if (!t.u) return renderExpand(i);
  if (!t.b) return renderBuildMenu(i);
  renderBuilding(i);
}

function renderBuildMenu(i) {
  setSheet('Build', true);
  const grid = el('div', 'cards');
  for (const type of BUILD_ORDER) {
    const T0 = TYPES[type];
    const b = el('button', 'card');
    b.appendChild(iconCanvas(type, 44));
    const txt = el('div', '', `<div class="ct">${T0.name}</div><div class="cd">${effectLine(type, 1)}</div><div class="cc"></div>`);
    b.appendChild(txt);
    const costEl = txt.querySelector('.cc');
    b.addEventListener('click', () => build(i, type));
    grid.appendChild(b);
    updaters.push(() => {
      const c = buildCost(type);
      costEl.innerHTML = fmtCost(c) + (overCap(c) ? ' <span class="c-bad">(storage!)</span>' : '');
      b.disabled = !canAfford(c);
    });
  }
  sheetBody.appendChild(grid);
  refreshSheet();
}
function effectLine(type, L) {
  const s = stats(type, L);
  switch (type) {
    case 'mine': return `+${fmt(s.ore)} ore/s · ${s.power}⚡`;
    case 'solar': return `+${fmt(s.power)}⚡ power`;
    case 'refinery': return `${fmt(s.oreUse)} ore → ${fmt(s.credits)} cr/s · ${s.power}⚡`;
    case 'depot': return `+${fmt(s.oreCap)} ore, +${fmt(s.crCap)} cr storage`;
    case 'habitat': return `+${s.col} colonists · ${s.power}⚡`;
    case 'cc': return `tap +${s.tap}, +${fmt(s.power)}⚡`;
  }
  return '';
}

function build(i, type) {
  const c = buildCost(type);
  if (!canAfford(c)) { sfx.no(); buzz(20); return; }
  pay(c);
  S.tiles[i].b = type; S.tiles[i].l = 1; S.stats.built++;
  recalc(); save();
  sfx.build(); buzz(25);
  const [x, y] = tileXY(i);
  floaters.push({ x: x + T / 2, y: y + T / 3, t: 0, s: 'Built!', c: '#7dfc9a' });
  renderBuilding(i);
}

function renderBuilding(i) {
  const t = S.tiles[i], type = t.b, T0 = TYPES[type];
  setSheet(`${T0.name}`, true);
  const info = el('div', 'info');
  info.appendChild(iconCanvas(type, 64));
  info.appendChild(el('p', '', T0.desc));
  sheetBody.appendChild(info);

  const st = el('div', 'stats');
  sheetBody.appendChild(st);
  const btn = el('button', 'btn', 'Upgrade<small></small>');
  sheetBody.appendChild(btn);
  const note = el('div', 'note');
  sheetBody.appendChild(note);
  btn.addEventListener('click', () => upgrade(i));

  updaters.push(() => {
    const L = t.l, now = stats(type, L), nx = stats(type, L + 1);
    const rows = [['Level', L, L + 1]];
    const add = (label, k, sfxs = '', mul = 1) => { if (now[k] != null || nx[k] != null) rows.push([label, fmt((now[k] || 0) * mul) + sfxs, fmt((nx[k] || 0) * mul) + sfxs]); };
    if (type === 'cc') { add('Tap strength', 'tap', ' ore'); add('Power', 'power', '⚡'); add('Ore storage', 'oreCap'); add('Credit storage', 'crCap'); }
    if (type === 'mine') { add('Ore', 'ore', '/s'); add('Power use', 'power', '⚡', -1); }
    if (type === 'solar') { add('Power', 'power', '⚡'); }
    if (type === 'refinery') { add('Credits', 'credits', '/s'); add('Ore used', 'oreUse', '/s'); add('Power use', 'power', '⚡', -1); }
    if (type === 'depot') { add('Ore storage', 'oreCap'); add('Credit storage', 'crCap'); }
    if (type === 'habitat') { add('Colonists', 'col'); add('Power use', 'power', '⚡', -1); }
    const sig = rows.map(r => r.join('|')).join(';');
    if (st.dataset.sig !== sig) {
      st.dataset.sig = sig;
      st.innerHTML = rows.map(([a, b, c]) => `<div class="stat">${a}<b>${b} <span class="up">→ ${c}</span></b></div>`).join('');
    }
    const c = upgradeCost(type, L);
    btn.querySelector('small').innerHTML = fmtCost(c);
    btn.disabled = !canAfford(c);
    let msg = '';
    if (overCap(c)) { msg = 'Not enough storage for this upgrade. Build or upgrade a Storage Depot (or the Command Center).'; note.className = 'note warn'; }
    else if (type !== 'cc' && (L + 1) % 10 === 0) { msg = `Level ${L + 1} doubles this building's output!`; note.className = 'note'; }
    else if (R.eff < 1 && type !== 'solar' && type !== 'depot' && type !== 'cc') { msg = `Low power: running at ${Math.round(R.eff * 100)}%. Build or upgrade Solar Arrays.`; note.className = 'note warn'; }
    else note.className = 'note';
    if (note.textContent !== msg) note.textContent = msg;
  });
  refreshSheet();
}

function upgrade(i) {
  const t = S.tiles[i], c = upgradeCost(t.b, t.l);
  if (!canAfford(c)) { sfx.no(); buzz(20); return; }
  pay(c); t.l++;
  recalc(); save();
  sfx.upgrade(); buzz(20);
  const [x, y] = tileXY(i);
  floaters.push({ x: x + T / 2, y: y + T / 3, t: 0, s: 'Lv ' + t.l, c: '#4fd1ff' });
  refreshSheet();
}

function renderExpand(i) {
  setSheet('Expand colony', true);
  sheetBody.appendChild(el('div', 'help', '<p>Clear this patch of asteroid so you can build on it. Each expansion costs more than the last.</p>'));
  const btn = el('button', 'btn', 'Expand<small></small>');
  sheetBody.appendChild(btn);
  const note = el('div', 'note');
  sheetBody.appendChild(note);
  btn.addEventListener('click', () => {
    const c = expandCost();
    if (!canAfford(c)) { sfx.no(); buzz(20); return; }
    pay(c); S.tiles[i].u = true; S.stats.expands++;
    recalc(); save(); sfx.build(); buzz(25);
    renderBuildMenu(i);
  });
  updaters.push(() => {
    const c = expandCost();
    btn.querySelector('small').innerHTML = fmtCost(c);
    btn.disabled = !canAfford(c);
    note.textContent = S.stats.credits < 1 ? 'Credits come from Refineries.' : '';
  });
  refreshSheet();
}
function refreshSheet() { for (const u of updaters) u(); }

// ---------------------------------------------------------------- HUD
const hud = {
  ore: document.getElementById('r-ore'), cr: document.getElementById('r-cr'),
  pw: document.getElementById('r-pw'), col: document.getElementById('r-col'),
};
function setText(node, s) { if (node.textContent !== s) node.textContent = s; }
function renderHud() {
  setText(hud.ore.querySelector('.v'), fmt(S.ore));
  setText(hud.ore.querySelector('.cap'), '/' + fmt(R.oreCap));
  setText(hud.ore.querySelector('.rate'), (R.ore >= 0 ? '+' : '') + fmt(R.ore) + '/s');
  hud.ore.classList.toggle('full', S.ore >= R.oreCap - 0.01);
  setText(hud.cr.querySelector('.v'), fmt(S.credits));
  setText(hud.cr.querySelector('.cap'), '/' + fmt(R.crCap));
  setText(hud.cr.querySelector('.rate'), '+' + fmt(R.credits) + '/s');
  hud.cr.classList.toggle('full', S.credits >= R.crCap - 0.01);
  setText(hud.pw.querySelector('.v'), fmt(R.supply));
  setText(hud.pw.querySelector('.cap'), '/' + fmt(R.demand));
  setText(hud.pw.querySelector('.rate'), R.eff < 1 ? `${Math.round(R.eff * 100)}% speed` : 'power ok');
  hud.pw.classList.toggle('low', R.eff < 1);
  setText(hud.col.querySelector('.v'), fmt(R.col));
  setText(hud.col.querySelector('.rate'), '+' + Math.round((R.bonus - 1) * 100) + '% prod');
}

// ---------------------------------------------------------------- toast & modal
let toastTimer = 0;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}
function modal(title, html, buttons) {
  const m = document.getElementById('modal');
  document.getElementById('modal-title').textContent = title;
  const body = document.getElementById('modal-body');
  body.innerHTML = '';
  if (typeof html === 'string') body.innerHTML = html; else body.appendChild(html);
  const bw = document.getElementById('modal-btns'); bw.innerHTML = '';
  for (const b of buttons) {
    const e = el('button', 'btn ' + (b.cls || ''), b.label);
    e.addEventListener('click', () => { initAudio(); if (b.keep !== true) m.hidden = true; b.fn && b.fn(); });
    bw.appendChild(e);
  }
  m.hidden = false;
}
document.getElementById('btn-menu').addEventListener('click', openMenu);
function openMenu() {
  initAudio(); sfx.select();
  const wrap = el('div');
  const row = (label, key) => {
    const r = el('div', 'row', `<span>${label}</span>`);
    const tg = el('button', 'toggle' + (S[key] ? ' on' : ''), S[key] ? 'ON' : 'OFF');
    tg.addEventListener('click', () => { S[key] = !S[key]; tg.className = 'toggle' + (S[key] ? ' on' : ''); tg.textContent = S[key] ? 'ON' : 'OFF'; save(); });
    r.appendChild(tg); wrap.appendChild(r);
  };
  row('Sound', 'sound'); row('Vibration', 'haptics');
  wrap.appendChild(el('div', 'note', `Grim Colony v${VERSION} · progress saves automatically on this phone.`));
  modal('Menu', wrap, [
    { label: 'Resume' },
    { label: 'Reset progress', cls: 'danger', fn: () => modal('Reset progress?', 'This wipes your colony and starts over. It can\'t be undone.', [
      { label: 'Cancel', cls: 'ghost' },
      { label: 'Yes, reset', cls: 'danger', fn: () => { S = freshState(); recalc(); save(); selected = -1; renderHome(); renderGoal(); toast('New colony founded.'); } },
    ]) },
  ]);
}

// ---------------------------------------------------------------- loop
let lastWall = Date.now();
let lastFrame = performance.now();
let uiTimer = 0, saveTimer = 0, puffTimer = 0;

function catchUp(showModal) {
  const now = Date.now();
  const away = Math.min(OFFLINE_CAP, Math.max(0, (now - lastWall) / 1000));
  lastWall = now;
  if (away < 2) return;
  const got = simLong(away);
  if (showModal && away >= 60 && (got.ore > 0.5 || got.credits > 0.5)) {
    modal('Welcome back', `While you were away for <b>${fmtTime(away)}</b>, your colony produced:<br><br>
      <b class="c-ore">+${fmt(got.ore)} ore</b>${got.credits > 0.5 ? `<br><b class="c-cr">+${fmt(got.credits)} credits</b>` : ''}
      ${(S.ore >= R.oreCap - 0.5 || S.credits >= R.crCap - 0.5) ? '<br><br>Your storage filled up while you were gone. Storage Depots let you bank more.' : ''}
      ${away >= OFFLINE_CAP ? '<br><br><small>Offline earnings max out at 8 hours.</small>' : ''}`,
      [{ label: 'Collect' }]);
  }
  save();
}

function frame(nowMs) {
  const dt = Math.min(0.1, (nowMs - lastFrame) / 1000);
  lastFrame = nowMs;
  const wall = Date.now();
  if (wall - lastWall > 3000) catchUp(true);     // tab was paused/throttled
  lastWall = wall;
  time += dt;
  sim(dt);
  ccPop = Math.max(0, ccPop - dt * 5);
  for (let k = floaters.length - 1; k >= 0; k--) { floaters[k].t += dt; if (floaters[k].t > 1) floaters.splice(k, 1); }
  puffTimer += dt;
  if (puffTimer > 0.35) {
    puffTimer = 0;
    if (R.eff > 0 && R.oreUse > 0 && S.ore > 0.5) S.tiles.forEach((t, i) => {
      if (t.b !== 'refinery') return;
      const [x, y] = tileXY(i); const s = T * 0.84, u = s / 100;
      puffs.push({ x: x + (T - s) / 2 + s / 2 + 15 * u, y: y + (T - s) / 2 + s / 2 - 38 * u, r: 3 * u, t: 0, life: 1.6 });
    });
  }
  for (let k = puffs.length - 1; k >= 0; k--) { const p = puffs[k]; p.t += dt; p.y -= dt * T * 0.35; p.x += dt * T * 0.1; if (p.t > p.life) puffs.splice(k, 1); }

  uiTimer += dt;
  if (uiTimer > 0.2) { uiTimer = 0; renderHud(); refreshSheet(); checkGoal(); renderGoal(); }
  saveTimer += dt;
  if (saveTimer > 5) { saveTimer = 0; save(); }

  draw();
  requestAnimationFrame(frame);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) save();
  else { catchUp(true); lastFrame = performance.now(); }
});
window.addEventListener('pagehide', save);
window.addEventListener('resize', resize);
// stop long-press menus / double-tap zoom anywhere
document.addEventListener('contextmenu', e => e.preventDefault());
document.addEventListener('dblclick', e => e.preventDefault());

// ---------------------------------------------------------------- boot
S = load();
recalc();
lastWall = S.t || Date.now();
resize();
renderHome();
renderHud();
renderGoal();
catchUp(true);
requestAnimationFrame(t => { lastFrame = t; frame(t); });

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW registration failed', e));
}
window.__grim = { get S() { return S; }, get R() { return R; }, VERSION };   // handy for testing
})();
