// Mothlight — a tiny tower-defense idler. One path, two sockets, five waves.
const DT = 0.05;
const BASE_HP = 20;
const PATH = [[20, 215], [180, 215], [180, 95], [400, 95], [400, 215], [620, 215], [620, 135], [742, 135]];
const SOCKETS = [{ x: 295, y: 258 }, { x: 525, y: 258 }];
const TOWERS = {
  lamp: { label: 'Lamp', cost: 22, dmg: 7, cd: 0.45, range: 172, growth: 1.5, color: '#ffcf5c' },
  beacon: { label: 'Beacon', cost: 34, dmg: 30, cd: 1.7, range: 214, growth: 1.6, color: '#6fe3c4' },
};
const WAVES = [
  { count: 10, hp: 14, speed: 55, gap: 1.1, bounty: 3 },
  { count: 14, hp: 34, speed: 62, gap: 0.95, bounty: 4 },
  { count: 20, hp: 64, speed: 74, gap: 0.8, bounty: 5 },
  { count: 24, hp: 85, speed: 80, gap: 0.7, bounty: 6 },
  { count: 18, hp: 120, speed: 76, gap: 0.7, bounty: 7, boss: { hp: 500, speed: 40, bounty: 60 } },
];

const SEGMENTS = [];
let PATH_LEN = 0;
for (let i = 1; i < PATH.length; i++) {
  const a = PATH[i - 1], b = PATH[i];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  SEGMENTS.push({ a, b, len, start: PATH_LEN });
  PATH_LEN += len;
}
export const pathLength = PATH_LEN;
export const pathPoints = PATH.map(([x, y]) => ({ x, y }));

export function pointAt(d) {
  const dist = Math.max(0, Math.min(PATH_LEN, d));
  for (const s of SEGMENTS) {
    if (dist <= s.start + s.len) {
      const t = (dist - s.start) / s.len;
      return { x: s.a[0] + (s.b[0] - s.a[0]) * t, y: s.a[1] + (s.b[1] - s.a[1]) * t };
    }
  }
  const last = PATH[PATH.length - 1];
  return { x: last[0], y: last[1] };
}

const farmLevel = (s) => Math.max(1, s.cleared);
const nextLevel = (s) => Math.min(WAVES.length, s.cleared + 1);
const upgradeCost = (tower) => 18 + 10 * tower.level;

function makeWave(level, mode) {
  const w = WAVES[level - 1];
  const farming = mode === 'farm';
  const q = [];
  for (let i = 0; i < w.count; i++) {
    q.push({
      t: 0.5 + i * w.gap,
      hp: w.hp,
      speed: w.speed,
      kind: 'moth',
      bounty: farming ? Math.max(1, Math.ceil(w.bounty * 0.5)) : w.bounty,
    });
  }
  if (w.boss) {
    q.push({ t: 1.5, hp: w.boss.hp, speed: w.boss.speed, kind: 'boss', bounty: w.boss.bounty });
  }
  q.sort((a, b) => a.t - b.t);
  return { level, mode, q, i: 0, t: 0, enemies: [], baseHp: BASE_HP, baseMax: BASE_HP, nextId: 1 };
}

export function create() {
  const state = {
    v: 1,
    motes: 18,
    cleared: 0,
    mode: 'push',
    active: makeWave(1, 'push'),
    acc: 0,
    time: 0,
    sockets: [{ tower: { type: 'lamp', level: 1, cd: 0 } }, { tower: null }],
    stats: { kills: 0, leaks: 0, clears: 0, fails: 0 },
    offlineAborts: 0,
    last: 'Wave 1 is already at the gate — the starter Lamp holds the line.',
  };
  return state;
}

function endWave(s, survived) {
  const a = s.active;
  if (!a) return;
  if (a.mode === 'push') {
    if (survived) {
      s.cleared = Math.max(s.cleared, a.level);
      const bonus = 10 + 5 * a.level;
      s.motes += bonus;
      s.stats.clears++;
      s.last = `Wave ${a.level} cleared (+${bonus} motes). Push wave ${nextLevel(s)} or farm.`;
    } else {
      s.stats.fails++;
      s.last = `Wave ${a.level} failed — the moths reached the core. Back to farming.`;
    }
    s.mode = 'farm';
    s.active = makeWave(farmLevel(s), 'farm');
  } else {
    s.active = makeWave(a.level, 'farm');
    if (!survived) s.last = 'Farm run overwhelmed — the lanterns reset and try again.';
  }
}

function tick(s) {
  const a = s.active;
  if (!a) return;
  a.t += DT;
  while (a.i < a.q.length && a.q[a.i].t <= a.t) {
    const e = a.q[a.i++];
    a.enemies.push({ id: a.nextId++, hp: e.hp, max: e.hp, speed: e.speed, d: 0, kind: e.kind, bounty: e.bounty });
  }
  for (const e of a.enemies) e.d += e.speed * DT;

  for (let idx = 0; idx < s.sockets.length; idx++) {
    const tw = s.sockets[idx].tower;
    if (!tw) continue;
    const def = TOWERS[tw.type];
    if (tw.cd > 0) tw.cd = Math.max(0, tw.cd - DT);
    if (tw.cd > 0) continue;
    const pos = SOCKETS[idx];
    const range = def.range + (tw.level - 1) * 12;
    const priority = e => e.d + (tw.type === 'beacon' && e.kind === 'boss' ? PATH_LEN : 0);
    let best = null;
    for (const e of a.enemies) {
      if (e.d >= PATH_LEN) continue;
      const p = pointAt(e.d);
      if (Math.hypot(p.x - pos.x, p.y - pos.y) <= range && (!best || priority(e) > priority(best))) best = e;
    }
    if (!best) continue;
    tw.cd = def.cd;
    const hit = def.dmg * Math.pow(def.growth, tw.level - 1);
    best.hp -= best.kind === 'boss' ? Math.max(1, hit - 10) : hit;
    if (best.hp <= 0) {
      a.enemies.splice(a.enemies.indexOf(best), 1);
      s.motes += best.bounty;
      s.stats.kills++;
      s.last = best.kind === 'boss'
        ? `The boss moth dissolved (+${best.bounty} motes).`
        : `Moth felled (+${best.bounty} motes).`;
    }
  }

  for (let i = a.enemies.length - 1; i >= 0; i--) {
    const e = a.enemies[i];
    if (e.d < PATH_LEN) continue;
    a.enemies.splice(i, 1);
    a.baseHp -= e.kind === 'boss' ? BASE_HP : 1;
    s.stats.leaks++;
    s.last = e.kind === 'boss' ? 'The boss breached the lantern core!' : 'A moth slipped into the lantern core.';
  }

  if (a.baseHp <= 0) return endWave(s, false);
  if (a.i >= a.q.length && a.enemies.length === 0) endWave(s, true);
}

function offline(s, seconds, keepAttempt) {
  const hasStarted = s.active?.t > 0;
  s.time += seconds;
  if (!keepAttempt && hasStarted && s.mode === 'push') {
    s.mode = 'farm';
    s.active = null;
    s.offlineAborts++;
    s.last = 'Your push was dropped while away — the farm kept the lanterns warm.';
  }
  const minutes = Math.min(480, seconds / 60);
  const gain = minutes * (s.cleared ? 24 + 8 * s.cleared : 4);
  if (gain > 0) {
    s.motes += gain;
    if (gain >= 1) s.last = `Offline farm gathered +${Math.floor(gain)} motes. No new waves were cleared.`;
  }
}

export function advance(state, seconds, opts = {}) {
  if (!(seconds > 0)) return;
  if (opts.offline) return offline(state, seconds, opts.keepAttempt);
  state.time += seconds;
  if (!state.active) state.active = makeWave(state.mode === 'push' ? nextLevel(state) : farmLevel(state), state.mode);
  state.acc += seconds;
  let steps = Math.floor(state.acc / DT + 1e-9);
  if (steps > 4000) { steps = 4000; state.acc = 0; } else state.acc -= steps * DT;
  for (let n = 0; n < steps; n++) tick(state);
}

export function push(state) {
  const target = nextLevel(state);
  if (state.cleared >= WAVES.length) return false;
  if (state.mode === 'push' && state.active) return false;
  state.mode = 'push';
  state.active = makeWave(target, 'push');
  state.last = `Pushing wave ${target}. Hold the path.`;
  return true;
}

export function farm(state) {
  if (state.mode === 'farm') return false;
  state.mode = 'farm';
  state.active = makeWave(farmLevel(state), 'farm');
  state.last = `Farming wave ${farmLevel(state)} at half bounty — no new clears.`;
  return true;
}

export function build(state, socketIndex, type) {
  const def = TOWERS[type];
  const sock = state.sockets[socketIndex];
  if (!def || !sock || sock.tower || state.motes < def.cost) return false;
  state.motes -= def.cost;
  sock.tower = { type, level: 1, cd: 0 };
  state.last = `${def.label} built in socket ${socketIndex === 0 ? 'A' : 'B'} (-${def.cost} motes).`;
  return true;
}

export function fitTower(state, socketIndex, type) {
  const current = state.sockets[socketIndex]?.tower;
  if (!current) return build(state, socketIndex, type);
  if (!Object.hasOwn(TOWERS, type) || current.type === type || state.motes < TOWERS[type].cost) return false;
  state.motes -= TOWERS[type].cost;
  current.type = type;
  current.cd = 0;
  state.last = `Switched to ${TOWERS[type].label}; socket level retained.`;
  return true;
}

export function upgrade(state, socketIndex) {
  const sock = state.sockets[socketIndex];
  if (!sock || !sock.tower || sock.tower.level >= 3) return false;
  const cost = upgradeCost(sock.tower);
  if (state.motes < cost) return false;
  state.motes -= cost;
  sock.tower.level++;
  state.last = `${TOWERS[sock.tower.type].label} upgraded to level ${sock.tower.level} (-${cost} motes).`;
  return true;
}

export function snapshot(state) {
  return { currency: state.motes, currencyLabel: 'motes' };
}

export function rewardStudy(state) {
  const bonus = 6 + state.cleared * 2;
  state.motes += bonus;
  state.last = `Lampwright's note read (+${bonus} motes).`;
  return `+${bonus} motes. Scout tip: a Beacon prioritizes an armored boss over ordinary moths.`;
}

// ---- UI ---------------------------------------------------------------

const fmt = (n) => Math.max(0, Math.ceil(n));

export const game = {
  title: 'Mothlight',
  create,
  advance,
  mount,
  snapshot,
  rewardStudy,
};

export function mount(root, state, { changed } = {}) {
  const notify = () => { if (typeof changed === 'function') changed(); };
  root.classList.add('mtl-root');
  root.innerHTML = `
    <div class="mtl-shell">
      <header class="mtl-head">
        <div>
          <p class="mtl-sub">An idle tower defense at the edge of the dark.</p>
        </div>
        <div class="mtl-chips">
          <span class="mtl-chip mtl-motes"><b data-motes>0</b> motes</span>
          <span class="mtl-chip" data-wave>Wave —</span>
          <span class="mtl-chip" data-mode>Farming</span>
          <span class="mtl-chip" data-core>Core 20/20</span>
        </div>
      </header>
      <div class="mtl-map">
        <svg viewBox="0 0 800 320" role="img" aria-label="Mothlight map: one winding path from the dark woods to the lantern core">
          <defs>
            <linearGradient id="mtl-bg" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stop-color="#101a3d"/><stop offset="1" stop-color="#1d2b52"/>
            </linearGradient>
            <linearGradient id="mtl-trail" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stop-color="#4a5a8a"/><stop offset="1" stop-color="#8f7cc9"/>
            </linearGradient>
            <radialGradient id="mtl-glow"><stop offset="0" stop-color="#ffd978" stop-opacity=".9"/><stop offset="1" stop-color="#ffd978" stop-opacity="0"/></radialGradient>
          </defs>
          <rect x="0" y="0" width="800" height="320" rx="18" fill="url(#mtl-bg)"/>
          <g class="mtl-stars" aria-hidden="true">
            <circle cx="90" cy="50" r="2"/><circle cx="210" cy="36" r="1.5"/><circle cx="360" cy="55" r="2"/>
            <circle cx="540" cy="40" r="1.5"/><circle cx="690" cy="66" r="2"/><circle cx="740" cy="240" r="1.5"/>
            <circle cx="60" cy="120" r="1.5"/><circle cx="470" cy="150" r="1.2"/>
          </g>
          <path class="mtl-trail-glow" d="${PATH.map((p, i) => (i ? 'L' : 'M') + p[0] + ' ' + p[1]).join(' ')}"/>
          <path class="mtl-trail" d="${PATH.map((p, i) => (i ? 'L' : 'M') + p[0] + ' ' + p[1]).join(' ')}"/>
          <g class="mtl-base" aria-hidden="true">
            <circle cx="752" cy="135" r="74" fill="url(#mtl-glow)" class="mtl-base-glow"/>
            <path d="M735 170 L770 170 L762 122 L735 122 Z" fill="#3b2e58" stroke="#c9b8ff" stroke-width="2"/>
            <circle cx="748" cy="146" r="13" fill="#ffd978" class="mtl-core"/>
          </g>
          <g data-sockets-mark aria-hidden="true">
            <circle class="mtl-pad" cx="295" cy="258" r="24"/>
            <circle class="mtl-pad" cx="525" cy="258" r="24"/>
          </g>
          <g data-towers></g>
          <g data-enemies></g>
        </svg>
      </div>
      <div class="mtl-panel">
        <section class="mtl-waves" aria-label="Wave control">
          <h2>Next move</h2>
          <div class="mtl-actions">
            <button type="button" class="mtl-btn mtl-push" data-push>Push wave 1</button>
            <button type="button" class="mtl-btn mtl-farm" data-farm>Farm wave 1</button>
          </div>
          <p class="mtl-hint" data-hint>Clear wave 1, then choose: push deeper or farm safe motes.</p>
          <p class="mtl-log" data-log aria-live="polite"></p>
        </section>
        <section class="mtl-sockets" aria-label="Tower sockets">
          <h2>Sockets</h2>
          <div class="mtl-cards" data-cards></div>
        </section>
      </div>
    </div>`;

  const $ = (sel) => root.querySelector(sel);
  const el = {
    motes: $('[data-motes]'), wave: $('[data-wave]'), mode: $('[data-mode]'), core: $('[data-core]'),
    push: $('[data-push]'), farmBtn: $('[data-farm]'), hint: $('[data-hint]'), log: $('[data-log]'),
    cards: $('[data-cards]'), towers: $('[data-towers]'), enemies: $('[data-enemies]'),
    coreDot: $('.mtl-core'), baseGlow: $('.mtl-base-glow'),
  };

  const cardRefs = state.sockets.map((sock, i) => {
    const card = document.createElement('article');
    card.className = 'mtl-card';
    card.innerHTML = `
      <h3>Socket ${i === 0 ? 'A' : 'B'}</h3>
      <p class="mtl-card-status" data-status></p>
      <div class="mtl-card-actions">
        <button type="button" class="mtl-btn mtl-small" data-build="lamp">Lamp 22</button>
        <button type="button" class="mtl-btn mtl-small" data-build="beacon">Beacon 34</button>
        <button type="button" class="mtl-btn mtl-small mtl-up" data-upgrade>Upgrade</button>
      </div>`;
    const refs = {
      status: card.querySelector('[data-status]'),
      lamp: card.querySelector('[data-build="lamp"]'),
      beacon: card.querySelector('[data-build="beacon"]'),
      up: card.querySelector('[data-upgrade]'),
    };
    refs.lamp.addEventListener('click', () => { if (fitTower(state, i, 'lamp')) { notify(); render(); } });
    refs.beacon.addEventListener('click', () => { if (fitTower(state, i, 'beacon')) { notify(); render(); } });
    refs.up.addEventListener('click', () => { if (upgrade(state, i)) { notify(); render(); } });
    el.cards.appendChild(card);
    return refs;
  });

  const socketGroups = state.sockets.map((_, i) => {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('transform', `translate(${SOCKETS[i].x} ${SOCKETS[i].y})`);
    g.innerHTML = '<circle class="mtl-tower-halo" r="34"/><circle class="mtl-tower-body" r="16"/><circle class="mtl-tower-lamp" r="7"/>';
    el.towers.appendChild(g);
    return g;
  });

  const enemyNodes = new Map();

  el.push.addEventListener('click', () => { if (push(state)) { notify(); render(); } });
  el.farmBtn.addEventListener('click', () => { if (farm(state)) { notify(); render(); } });

  function render() {
    const a = state.active;
    el.motes.textContent = String(Math.floor(state.motes));
    el.wave.textContent = `Cleared ${state.cleared}/${WAVES.length} · ${a ? (a.mode === 'push' ? 'Pushing' : 'Farming') + ' wave ' + a.level : 'idle'}`;
    el.mode.textContent = state.mode === 'push' ? 'Push' : 'Farm';
    el.mode.classList.toggle('mtl-hot', state.mode === 'push');
    el.core.textContent = a ? `Core ${fmt(a.baseHp)}/${a.baseMax}` : 'Core safe';
    el.core.classList.toggle('mtl-hurt', !!a && a.baseHp <= 6);

    const allClear = state.cleared >= WAVES.length;
    el.push.textContent = allClear ? 'All waves cleared' : `Push wave ${nextLevel(state)}`;
    el.push.disabled = allClear || (state.mode === 'push' && !!state.active);
    el.farmBtn.textContent = state.mode === 'farm' ? `Farming wave ${farmLevel(state)}` : `Fall back to farm`;
    el.farmBtn.disabled = state.mode === 'farm';
    el.hint.textContent = allClear
      ? 'Every wave is cleared. Farm forever, or upgrade toward a perfect defense.'
      : nextLevel(state) === 5
        ? 'Boss moth: armored and fatal if it reaches the core. Beacons target it first.'
        : state.mode === 'push'
          ? 'Push in progress: leaks cost core health. Fall back before the core breaks.'
          : `Farm pays half bounty. Push wave ${nextLevel(state)} to clear it and raise the farm tier.`;
    if (el.log.textContent !== state.last) el.log.textContent = state.last || '';

    if (a) {
      const ratio = Math.max(0, a.baseHp / a.baseMax);
      el.coreDot.setAttribute('r', String(6 + 10 * ratio));
      el.coreDot.setAttribute('opacity', String(0.35 + 0.65 * ratio));
      el.baseGlow.setAttribute('opacity', String(0.25 + 0.75 * ratio));
    }

    state.sockets.forEach((sock, i) => {
      const refs = cardRefs[i];
      const tw = sock.tower;
      refs.status.textContent = tw
        ? `${TOWERS[tw.type].label} · level ${tw.level} · ${Math.round(TOWERS[tw.type].dmg * Math.pow(TOWERS[tw.type].growth, tw.level - 1))} dmg / ${TOWERS[tw.type].cd}s`
        : 'Empty — choose a Lamp (fast) or Beacon (heavy).';
      refs.lamp.disabled = tw?.type === 'lamp' || state.motes < TOWERS.lamp.cost;
      refs.beacon.disabled = tw?.type === 'beacon' || state.motes < TOWERS.beacon.cost;
      refs.up.disabled = !tw || tw.level >= 3 || state.motes < upgradeCost(tw);
      refs.up.textContent = !tw ? 'Upgrade' : tw.level >= 3 ? 'Max level' : `Upgrade ${upgradeCost(tw)}`;
      const g = socketGroups[i];
      g.style.display = tw ? '' : 'none';
      if (tw) {
        const def = TOWERS[tw.type];
        g.querySelector('.mtl-tower-halo').setAttribute('fill', def.color);
        g.querySelector('.mtl-tower-halo').setAttribute('opacity', '0.16');
        g.querySelector('.mtl-tower-body').setAttribute('fill', tw.type === 'lamp' ? '#7a5a1f' : '#1d5f52');
        g.querySelector('.mtl-tower-body').setAttribute('stroke', def.color);
        g.querySelector('.mtl-tower-lamp').setAttribute('fill', def.color);
        g.querySelector('.mtl-tower-lamp').setAttribute('r', String(5 + tw.level * 2));
      }
    });

    const live = new Set();
    if (a) {
      for (const e of a.enemies) {
        live.add(e.id);
        let node = enemyNodes.get(e.id);
        if (!node) {
          node = document.createElementNS('http://www.w3.org/2000/svg', 'g');
          node.innerHTML = '<circle class="mtl-moth-glow" r="10"/><circle class="mtl-moth" r="6"/>';
          el.enemies.appendChild(node);
          enemyNodes.set(e.id, node);
        }
        const p = pointAt(e.d);
        node.setAttribute('transform', `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`);
        const boss = e.kind === 'boss';
        const r = boss ? 13 : 6;
        const hp = Math.max(0.12, e.hp / e.max);
        node.querySelector('.mtl-moth').setAttribute('r', String(r * (0.72 + 0.28 * hp)));
        node.querySelector('.mtl-moth').setAttribute('fill', boss ? '#ff7ab8' : hp > 0.55 ? '#ffe6a3' : '#ff9d5c');
        node.querySelector('.mtl-moth-glow').setAttribute('r', String(r * 2));
        node.querySelector('.mtl-moth-glow').setAttribute('fill', boss ? '#ff7ab8' : '#ffe6a3');
      }
    }
    for (const [id, node] of enemyNodes) {
      if (!live.has(id)) { node.remove(); enemyNodes.delete(id); }
    }
  }

  render();
  return { render };
}
