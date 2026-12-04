// Orbital Junkyard — a small idle factory. No deps, no timers, no globals.
export const TITLE = 'Orbital Junkyard';

const STEP = 0.25;
const OFFLINE_CAP = 8 * 3600;
const OFFLINE_EFFICIENCY = 0.5;
const MAX_LIVE_STEP = 24 * 3600;
const EMA = 1 - Math.exp(-STEP / 1.2);
const STARTER = 15;
const DOCTRINE_UNLOCK = 60;
const STUDY_GRANT = 8;

const BASE = { tug: 0.5, sorter: 0.9, yield: 0.7, furnace: 0.55, value: 2 };

const UPGRADES = {
  tugs: { name: 'Tug fleet', base: 18, blurb: '+0.5 scrap/s extraction' },
  sorter: { name: 'Sorting rig', base: 30, blurb: '+0.9 scrap/s through sorting' },
  processor: { name: 'Furnace line', base: 45, blurb: '+0.55 parts/s shipped' },
};

const DOCTRINES = {
  haul: { name: 'Haul Union', blurb: '+50% extraction, -10% shipment value', extract: 1.5, value: 0.9 },
  assay: { name: 'Assay Guild', blurb: '+60% shipment value, -15% extraction', extract: 0.85, value: 1.6 },
};

function create() {
  return {
    v: 1,
    credits: STARTER,
    time: 0,
    raw: 0,
    sorted: 0,
    levels: { tugs: 1, sorter: 1, processor: 1 },
    doctrine: null,
    totals: { gathered: 0, sorted: 0, shipped: 0, credits: 0 },
    flow: { gather: 0, sort: 0, ship: 0 },
    acc: 0,
  };
}

function doctrineOf(state) {
  return (state.doctrine && DOCTRINES[state.doctrine]) || { extract: 1, value: 1 };
}

function caps(state) {
  return { raw: 10 + 2 * state.levels.tugs, sorted: 8 + 1.5 * state.levels.sorter };
}

function capacity(state) {
  const d = doctrineOf(state);
  return {
    gather: BASE.tug * state.levels.tugs * d.extract,
    sort: BASE.sorter * state.levels.sorter,
    ship: BASE.furnace * state.levels.processor,
    value: BASE.value * d.value,
    yield: BASE.yield,
  };
}

function costOf(kind, level) {
  return Math.ceil(UPGRADES[kind].base * Math.pow(1.6, level - 1));
}

function step(s, dt, cap, box) {
  const gathered = Math.max(0, Math.min(cap.gather * dt, box.raw - s.raw));
  s.raw += gathered;

  const sortWant = Math.min(cap.sort * dt, s.raw);
  let made = sortWant * cap.yield;
  made = Math.min(made, Math.max(0, box.sorted - s.sorted));
  const usedRaw = cap.yield > 0 ? made / cap.yield : 0;
  s.raw = Math.max(0, s.raw - usedRaw);
  s.sorted += made;

  const shipped = Math.max(0, Math.min(cap.ship * dt, s.sorted));
  s.sorted = Math.max(0, s.sorted - shipped);
  const earned = shipped * cap.value;

  s.credits += earned;
  s.time += dt;
  s.totals.gathered += gathered;
  s.totals.sorted += made;
  s.totals.shipped += shipped;
  s.totals.credits += earned;

  s.flow.gather += (gathered / dt - s.flow.gather) * EMA;
  s.flow.sort += (made / dt - s.flow.sort) * EMA;
  s.flow.ship += (shipped / dt - s.flow.ship) * EMA;
}

function advance(state, seconds, { offline = false } = {}) {
  if (!state || typeof state !== 'object') return;
  let sec = Number(seconds);
  if (!Number.isFinite(sec) || sec <= 0) return;
  sec = offline
    ? Math.min(sec, OFFLINE_CAP) * OFFLINE_EFFICIENCY
    : Math.min(sec, MAX_LIVE_STEP);

  state.acc = (state.acc || 0) + sec;
  const steps = Math.floor(state.acc / STEP + 1e-9);
  state.acc = Math.max(0, state.acc - steps * STEP);
  if (steps <= 0) return;

  const cap = capacity(state);
  const box = caps(state);
  for (let i = 0; i < steps; i++) step(state, STEP, cap, box);
}

function upgrade(state, kind) {
  const def = UPGRADES[kind];
  if (!def) return { ok: false, reason: 'unknown upgrade' };
  const level = state.levels[kind];
  const cost = costOf(kind, level);
  if (state.credits + 1e-9 < cost) return { ok: false, reason: 'insufficient credits', cost };
  state.credits -= cost;
  state.levels[kind] = level + 1;
  return { ok: true, cost, level: level + 1 };
}

function chooseDoctrine(state, id) {
  if (state.doctrine) return { ok: false, reason: 'doctrine already chosen' };
  if (!DOCTRINES[id]) return { ok: false, reason: 'unknown doctrine' };
  if (state.credits + 1e-9 < DOCTRINE_UNLOCK) {
    return { ok: false, reason: `needs ${DOCTRINE_UNLOCK} credits` };
  }
  state.doctrine = id;
  return { ok: true, doctrine: id };
}

function snapshot(state) {
  return { currency: Math.floor(state.credits), currencyLabel: 'credits' };
}

function rewardStudy(state) {
  state.credits += STUDY_GRANT;
  state.totals.credits += STUDY_GRANT;
  return `+${STUDY_GRANT} credits. Shipping tip: a full sorted buffer means the furnace can’t keep up.`;
}

// ---------- presentation ----------

const SVG_MARKUP = `
<svg class="ojf-svg" viewBox="0 0 720 210" role="img" aria-labelledby="ojf-svg-title">
  <title id="ojf-svg-title">Tugs pull junk from orbit, sorting rigs grade it, furnace lines ship parts.</title>
  <defs>
    <linearGradient id="ojf-panel" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#232c49"/><stop offset="1" stop-color="#141a2e"/>
    </linearGradient>
    <radialGradient id="ojf-planet" cx="0.35" cy="0.3" r="0.9">
      <stop offset="0" stop-color="#ffd88a"/><stop offset="0.5" stop-color="#ff9b5c"/><stop offset="1" stop-color="#a84567"/>
    </radialGradient>
    <linearGradient id="ojf-pipe-teal" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#5eead4" stop-opacity="0.2"/><stop offset="1" stop-color="#5eead4"/>
    </linearGradient>
    <linearGradient id="ojf-pipe-warm" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#ffc266" stop-opacity="0.2"/><stop offset="1" stop-color="#ff7aa8"/>
    </linearGradient>
  </defs>
  <ellipse class="ojf-orbit" cx="350" cy="112" rx="312" ry="82"/>
  <ellipse class="ojf-orbit ojf-orbit--inner" cx="350" cy="112" rx="252" ry="52"/>
  <circle class="ojf-planet" cx="640" cy="186" r="66" fill="url(#ojf-planet)"/>
  <ellipse class="ojf-ring" cx="640" cy="186" rx="98" ry="20"/>
  <g class="ojf-spin">
    <circle cx="78" cy="64" r="3.5" fill="#5eead4"/>
    <circle cx="112" cy="154" r="2.5" fill="#ffc266"/>
    <circle cx="606" cy="46" r="3" fill="#ff7aa8"/>
    <circle cx="558" cy="170" r="2" fill="#9fb8ff"/>
    <path d="M166 46 l7 4 v8 l-7 4 -7-4 v-8 z" fill="#9fb8ff" opacity=".8"/>
    <path d="M676 84 l6 3 v7 l-6 3 -6-3 v-7 z" fill="#5eead4" opacity=".7"/>
  </g>
  <g class="ojf-node ojf-node--gather">
    <rect x="150" y="78" width="110" height="70" rx="14" fill="url(#ojf-panel)" stroke="#5eead4" stroke-opacity=".6"/>
    <path d="M178 106 h24 m-8-8 8 8 -8 8" stroke="#5eead4" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="228" cy="100" r="4" fill="#5eead4"/>
    <circle cx="238" cy="100" r="4" fill="#5eead4" opacity=".55"/>
    <text x="205" y="138" text-anchor="middle">GATHER</text>
  </g>
  <g class="ojf-node ojf-node--sort">
    <rect x="300" y="78" width="110" height="70" rx="14" fill="url(#ojf-panel)" stroke="#ffc266" stroke-opacity=".6"/>
    <rect x="338" y="96" width="9" height="9" rx="2" fill="#ffc266"/>
    <rect x="351" y="96" width="9" height="9" rx="2" fill="#ffc266" opacity=".65"/>
    <rect x="338" y="109" width="9" height="9" rx="2" fill="#ffc266" opacity=".65"/>
    <rect x="351" y="109" width="9" height="9" rx="2" fill="#ffc266"/>
    <text x="355" y="138" text-anchor="middle">SORT</text>
  </g>
  <g class="ojf-node ojf-node--ship">
    <rect x="450" y="78" width="110" height="70" rx="14" fill="url(#ojf-panel)" stroke="#ff7aa8" stroke-opacity=".6"/>
    <path d="M492 114 h20 m-10-12 v24 m0-24 l-7 7 m7-7 7 7" stroke="#ff7aa8" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="505" y="138" text-anchor="middle">SHIP</text>
  </g>
  <path class="ojf-pipe ojf-pipe--gather" d="M260 113 H300" fill="none" stroke="url(#ojf-pipe-teal)" stroke-width="5" stroke-linecap="round"/>
  <path class="ojf-pipe ojf-pipe--sort" d="M410 113 H450" fill="none" stroke="url(#ojf-pipe-warm)" stroke-width="5" stroke-linecap="round"/>
  <path class="ojf-pipe ojf-pipe--ship" d="M560 113 Q600 113 616 140" fill="none" stroke="#ff7aa8" stroke-width="4" stroke-linecap="round"/>
</svg>`;

const STAGES = [
  { id: 'gather', title: 'Extraction', sub: 'Tug fleet', unit: 'scrap' },
  { id: 'sort', title: 'Sorting', sub: 'Sorting rig', unit: 'parts' },
  { id: 'ship', title: 'Shipping', sub: 'Furnace line', unit: 'credits' },
];

function fmt(n) {
  n = Number.isFinite(n) ? Math.max(0, n) : 0;
  if (n < 1000) return n < 100 ? n.toFixed(1) : String(Math.floor(n));
  const units = ['K', 'M', 'B', 'T'];
  let i = -1;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i += 1;
  }
  return n.toFixed(n < 10 ? 2 : 1) + units[i];
}

function h(doc, tag, cls, text) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}

function stageState(s, box) {
  const rawFull = s.raw >= box.raw - 1e-6;
  const sortedFull = s.sorted >= box.sorted - 1e-6;
  return {
    gather: rawFull ? ['backed', 'Buffer full'] : s.flow.gather < 0.01 ? ['idle', 'Idle'] : ['ok', 'Collecting'],
    sort: s.raw <= 1e-6 ? ['starved', 'Starved — no scrap'] : sortedFull ? ['backed', 'Backed up — bin full'] : ['ok', 'Sorting'],
    ship: s.sorted <= 1e-6 ? ['starved', 'Starved — no parts'] : ['ok', 'Shipping'],
  };
}

function mount(root, state, { changed } = {}) {
  const notify = typeof changed === 'function' ? changed : () => {};
  const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('mount(root, state) needs a DOM element');
  root.classList.add('ojf');
  root.replaceChildren();

  const status = { text: 'Salvage lane open. Tugs are collecting.' };
  const statusEl = h(doc, 'p', 'ojf-status');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  const head = h(doc, 'header', 'ojf-head');
  const titleBox = h(doc, 'div', 'ojf-title');
  titleBox.append(
    h(doc, 'p', 'ojf-kicker', 'Reclaim the belt. Sort the wreck. Ship the future.'),
  );
  const bank = h(doc, 'div', 'ojf-bank');
  const creditsEl = h(doc, 'strong', 'ojf-credits', '0');
  const currencyEl = h(doc, 'span', 'ojf-cur', 'credits');
  const lifeEl = h(doc, 'span', 'ojf-life', '');
  bank.append(creditsEl, currencyEl, lifeEl);
  head.append(titleBox, bank);

  const viz = h(doc, 'div', 'ojf-viz');
  viz.innerHTML = SVG_MARKUP;

  const grid = h(doc, 'section', 'ojf-stages');
  grid.setAttribute('aria-label', 'Production stages');
  const stageEls = {};
  for (const meta of STAGES) {
    const card = h(doc, 'article', 'ojf-stage ojf-stage--' + meta.id);
    const top = h(doc, 'div', 'ojf-stage-top');
    const chip = h(doc, 'span', 'ojf-chip', 'Idle');
    top.append(h(doc, 'h3', 'ojf-stage-title', meta.title), chip);
    const rate = h(doc, 'p', 'ojf-rate', '0.0 /s');
    const barWrap = h(doc, 'div', 'ojf-bar');
    const fill = h(doc, 'i', 'ojf-fill');
    barWrap.append(fill);
    const buf = h(doc, 'p', 'ojf-buf', '');
    const sub = h(doc, 'p', 'ojf-sub', meta.sub);
    card.append(top, rate, barWrap, buf, sub);
    if (meta.id === 'ship') barWrap.hidden = true;
    grid.append(card);
    stageEls[meta.id] = { chip, rate, fill, buf, barWrap };
  }

  const shop = h(doc, 'section', 'ojf-shop');
  shop.setAttribute('aria-label', 'Upgrades');
  const buyEls = {};
  for (const kind of Object.keys(UPGRADES)) {
    const btn = h(doc, 'button', 'ojf-buy');
    btn.type = 'button';
    const name = h(doc, 'span', 'ojf-buy-name', UPGRADES[kind].name);
    const cost = h(doc, 'span', 'ojf-buy-cost', '');
    btn.append(name, cost);
    btn.addEventListener('click', () => {
      const r = upgrade(state, kind);
      status.text = r.ok
        ? `${UPGRADES[kind].name} now level ${r.level}. ${UPGRADES[kind].blurb}.`
        : `Need ${fmt(r.cost)} credits for ${UPGRADES[kind].name}.`;
      notify();
      render();
    });
    shop.append(btn);
    buyEls[kind] = { btn, cost };
  }

  const docBox = h(doc, 'section', 'ojf-doctrine');
  const docHead = h(doc, 'div', 'ojf-doc-head');
  const docNote = h(doc, 'p', 'ojf-doc-note', '');
  docHead.append(h(doc, 'h3', 'ojf-doc-title', 'Operating mode'), docNote);
  const docGrid = h(doc, 'div', 'ojf-doc-grid');
  const docEls = {};
  for (const id of Object.keys(DOCTRINES)) {
    const def = DOCTRINES[id];
    const btn = h(doc, 'button', 'ojf-doc');
    btn.type = 'button';
    btn.append(h(doc, 'span', 'ojf-doc-name', def.name), h(doc, 'span', 'ojf-doc-blurb', def.blurb));
    btn.addEventListener('click', () => {
      const r = chooseDoctrine(state, id);
      status.text = r.ok ? `${def.name} selected. ${def.blurb}.` : `Doctrine unavailable: ${r.reason}.`;
      notify();
      render();
    });
    docGrid.append(btn);
    docEls[id] = btn;
  }
  docBox.append(docHead, docGrid);

  root.append(head, viz, grid, shop, docBox, statusEl);

  function render() {
    const box = caps(state);
    const cap = capacity(state);
    const st = stageState(state, box);

    creditsEl.textContent = fmt(state.credits);
    lifeEl.textContent = `shipped ${fmt(state.totals.shipped)} · earned ${fmt(state.totals.credits)}`;

    const actual = { gather: state.flow.gather, sort: state.flow.sort, ship: state.flow.ship };
    const shown = {
      gather: `${fmt(actual.gather)} scrap/s`,
      sort: `${fmt(actual.sort)} parts/s`,
      ship: `${fmt(actual.ship * cap.value)} credits/s`,
    };
    const buffers = {
      gather: [`${fmt(state.raw)} / ${fmt(box.raw)} scrap`, box.raw ? state.raw / box.raw : 0],
      sort: [`${fmt(state.sorted)} / ${fmt(box.sorted)} parts`, box.sorted ? state.sorted / box.sorted : 0],
      ship: [`${fmt(state.totals.shipped)} shipped lifetime`, 0],
    };

    for (const meta of STAGES) {
      const el = stageEls[meta.id];
      const [chipState, chipText] = st[meta.id];
      el.rate.textContent = shown[meta.id];
      el.buf.textContent = buffers[meta.id][0];
      el.chip.textContent = chipText;
      el.chip.setAttribute('data-state', chipState);
      if (meta.id !== 'ship') {
        el.fill.style.width = Math.max(0, Math.min(100, buffers[meta.id][1] * 100)).toFixed(2) + '%';
      }
    }

    const active = [];
    if (actual.gather > 0.02) active.push('gather');
    if (actual.sort > 0.02) active.push('sort');
    if (actual.ship > 0.02) active.push('ship');
    root.setAttribute('data-active', active.join(' '));

    for (const kind of Object.keys(UPGRADES)) {
      const { btn, cost } = buyEls[kind];
      const price = costOf(kind, state.levels[kind]);
      cost.textContent = `Lv ${state.levels[kind]} · ${fmt(price)} credits`;
      btn.disabled = state.credits + 1e-9 < price;
      btn.setAttribute('aria-label', `${UPGRADES[kind].name}, level ${state.levels[kind]}, costs ${price} credits`);
    }

    const locked = state.credits + 1e-9 < DOCTRINE_UNLOCK;
    docNote.textContent = state.doctrine
      ? 'Operating mode selected.'
      : locked
        ? `Choose once at ${DOCTRINE_UNLOCK} credits (you have ${fmt(state.credits)}).`
        : 'Choose once — this shapes every shipment.';
    for (const id of Object.keys(DOCTRINES)) {
      const btn = docEls[id];
      btn.disabled = Boolean(state.doctrine) || locked;
      btn.setAttribute('data-chosen', state.doctrine === id ? 'true' : 'false');
    }

    statusEl.textContent = status.text;
  }

  render();
  return { render };
}

export const game = {
  title: TITLE,
  create,
  advance,
  mount,
  snapshot,
  rewardStudy,
  upgrade,
  chooseDoctrine,
  capacity,
  caps,
};

export default game;
