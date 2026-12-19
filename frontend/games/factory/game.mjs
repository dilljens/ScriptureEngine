// Orbital Junkyard — a small idle factory. No deps, no timers, no globals.
import { sound, floatText, burst, shake, pop } from '../effects.mjs';

export const TITLE = 'Orbital Junkyard';

const STEP = 0.25;
const OFFLINE_CAP = 8 * 3600;
const OFFLINE_EFFICIENCY = 0.5;
const MAX_LIVE_STEP = 24 * 3600;
const EMA = 1 - Math.exp(-STEP / 1.2);
const STARTER = 15;
const DOCTRINE_UNLOCK = 60;
const STUDY_GRANT = 8;

const BASE = { tug: 0.5, sorter: 0.9, yield: 0.7, binsYield: 0.06, furnace: 0.55, value: 2 };

const UPGRADES = {
  tugs: { name: 'Tug fleet', base: 18, blurb: '+0.5 scrap/s extraction' },
  sorter: { name: 'Sorting rig', base: 30, blurb: '+0.9 scrap/s through sorting' },
  processor: { name: 'Furnace line', base: 45, blurb: '+0.55 parts/s shipped' },
  bins: { name: 'Cargo bays', base: 26, blurb: '+4 scrap/parts hold, +6% sorting yield' },
};

// Delivery contracts: cumulative shipped goals that pay a bonus and give the
// next few minutes a target. After the fixed chain, the goals keep scaling.
const CONTRACTS = [
  { goal: 20, reward: 25 },
  { goal: 75, reward: 70 },
  { goal: 220, reward: 190 },
  { goal: 600, reward: 520 },
  { goal: 1600, reward: 1400 },
];

export function contractAt(index) {
  if (index < CONTRACTS.length) return CONTRACTS[index];
  const step = index - CONTRACTS.length + 1;
  const goal = Math.round(CONTRACTS[CONTRACTS.length - 1].goal * Math.pow(2.6, step));
  return { goal, reward: Math.round(goal * 1.2) };
}

function levelOf(state, kind) {
  const level = state.levels?.[kind];
  return Number.isFinite(level) ? level : 1;
}

const DOCTRINES = {
  // Haul boosts raw intake but takes a value haircut; Assay pays more per part
  // but its careful grading slows the furnace line. Both land near parity on a
  // balanced economy and win on their own bottleneck-heavy builds.
  haul: { name: 'Haul Union', blurb: '+60% extraction, -10% shipment value', extract: 1.6, value: 0.9, ship: 1 },
  assay: { name: 'Assay Guild', blurb: '+30% shipment value, -30% furnace speed', extract: 1, value: 1.3, ship: 0.7 },
};

// Endless blueprint ladder: after clearing contract 5 you may recycle the
// line (reset shop, credits, doctrine and contract progress) for a permanent
// blueprint level. Foundry boosts value; Logistics boosts extraction.
const PRESTIGE_CONTRACTS = 5;
const BLUEPRINTS = {
  foundry: { name: 'Foundry Charter', blurb: '+12% shipment value per level' },
  logistics: { name: 'Logistics Charter', blurb: '+20% extraction per level' },
};
const blueprintsOf = (state) => ({
  foundry: Number.isFinite(state.blueprints?.foundry) ? state.blueprints.foundry : 0,
  logistics: Number.isFinite(state.blueprints?.logistics) ? state.blueprints.logistics : 0,
});
const runShippedOf = (state) => Number.isFinite(state.runShipped)
  ? state.runShipped
  : (state.totals?.shipped ?? 0);

function create() {
  return {
    v: 1,
    credits: STARTER,
    time: 0,
    raw: 0,
    sorted: 0,
    levels: { tugs: 1, sorter: 1, processor: 1, bins: 1 },
    doctrine: null,
    contracts: 0,
    runShipped: 0,
    blueprints: { foundry: 0, logistics: 0 },
    totals: { gathered: 0, sorted: 0, shipped: 0, credits: 0 },
    flow: { gather: 0, sort: 0, ship: 0 },
    acc: 0,
  };
}

function doctrineOf(state) {
  return (state.doctrine && DOCTRINES[state.doctrine]) || { extract: 1, value: 1, ship: 1 };
}

function caps(state) {
  const bays = Math.max(1, levelOf(state, 'bins'));
  return {
    raw: 10 + 2 * state.levels.tugs + 4 * (bays - 1),
    sorted: 8 + 1.5 * state.levels.sorter + 4 * (bays - 1),
  };
}

function capacity(state) {
  const d = doctrineOf(state);
  const bp = blueprintsOf(state);
  return {
    gather: BASE.tug * state.levels.tugs * d.extract * (1 + 0.20 * bp.logistics),
    sort: BASE.sorter * state.levels.sorter,
    ship: BASE.furnace * state.levels.processor * d.ship,
    value: BASE.value * d.value * (1 + 0.12 * bp.foundry),
    yield: BASE.yield + BASE.binsYield * (levelOf(state, 'bins') - 1),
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
  const priorShipped = s.totals.shipped;
  const runBase = Number.isFinite(s.runShipped) ? s.runShipped : priorShipped;
  s.runShipped = runBase + shipped;
  s.totals.gathered += gathered;
  s.totals.sorted += made;
  s.totals.shipped += shipped;
  s.totals.credits += earned;

  s.flow.gather += (gathered / dt - s.flow.gather) * EMA;
  s.flow.sort += (made / dt - s.flow.sort) * EMA;
  s.flow.ship += (shipped / dt - s.flow.ship) * EMA;

  let done = s.contracts ?? 0;
  while (done < 1000) {
    const contract = contractAt(done);
    if (s.runShipped + 1e-9 < contract.goal) break;
    s.credits += contract.reward;
    s.totals.credits += contract.reward;
    done += 1;
  }
  s.contracts = done;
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
  const level = levelOf(state, kind);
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

function recycleLine(state, blueprintId) {
  const def = BLUEPRINTS[blueprintId];
  if (!def) return { ok: false, reason: 'unknown blueprint' };
  if ((state.contracts ?? 0) < PRESTIGE_CONTRACTS) {
    return { ok: false, reason: `clear ${PRESTIGE_CONTRACTS} contracts first` };
  }
  const bp = blueprintsOf(state);
  state.blueprints = { ...bp, [blueprintId]: bp[blueprintId] + 1 };
  state.credits = STARTER;
  state.raw = 0;
  state.sorted = 0;
  state.levels = { tugs: 1, sorter: 1, processor: 1, bins: 1 };
  state.doctrine = null;
  state.contracts = 0;
  state.runShipped = 0;
  state.flow = { gather: 0, sort: 0, ship: 0 };
  state.acc = 0;
  // Lifetime totals survive so scores/earned-per-minute remain cumulative.
  return { ok: true, blueprint: blueprintId, level: state.blueprints[blueprintId] };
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
    <linearGradient id="ojf-pipe-teal" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#5eead4" stop-opacity="0.2"/><stop offset="1" stop-color="#5eead4"/>
    </linearGradient>
    <linearGradient id="ojf-pipe-warm" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#ffc266" stop-opacity="0.2"/><stop offset="1" stop-color="#ff7aa8"/>
    </linearGradient>
  </defs>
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
  const svg = typeof viz.querySelector === 'function' ? viz.querySelector('svg') : null;

  const contractBox = h(doc, 'section', 'ojf-contract');
  contractBox.setAttribute('aria-label', 'Delivery contract');
  const contractTitle = h(doc, 'p', 'ojf-contract-name', '');
  const contractText = h(doc, 'p', 'ojf-contract-text', '');
  const contractBar = h(doc, 'div', 'ojf-bar ojf-cbar');
  const contractFill = h(doc, 'i', 'ojf-fill');
  contractBar.append(contractFill);
  contractBox.append(contractTitle, contractText, contractBar);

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
      if (r.ok) {
        status.text = `${UPGRADES[kind].name} now level ${r.level}. ${UPGRADES[kind].blurb}.`;
        sound('buy');
        pop(btn);
        if (svg) floatText(svg, 355, 66, `-${fmt(r.cost)}`, { color: '#eac081', size: 14 });
      } else {
        status.text = `Need ${fmt(r.cost)} credits for ${UPGRADES[kind].name}.`;
        sound('tap');
      }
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
      if (r.ok) {
        sound('upgrade');
        pop(btn);
        if (svg) burst(svg, 355, 100, { color: '#eac081', count: 8, spread: 36 });
      } else sound('tap');
      notify();
      render();
    });
    docGrid.append(btn);
    docEls[id] = btn;
  }
  docBox.append(docHead, docGrid);

  const bpBox = h(doc, 'section', 'ojf-doctrine ojf-blueprints');
  bpBox.setAttribute('aria-label', 'Recycling blueprints');
  const bpHead = h(doc, 'div', 'ojf-doc-head');
  const bpNote = h(doc, 'p', 'ojf-doc-note', '');
  bpHead.append(h(doc, 'h3', 'ojf-doc-title', 'Recycling'), bpNote);
  const bpGrid = h(doc, 'div', 'ojf-doc-grid');
  const bpEls = {};
  for (const id of Object.keys(BLUEPRINTS)) {
    const def = BLUEPRINTS[id];
    const btn = h(doc, 'button', 'ojf-doc');
    btn.type = 'button';
    const name = h(doc, 'span', 'ojf-doc-name', def.name);
    const blurb = h(doc, 'span', 'ojf-doc-blurb', def.blurb);
    btn.append(name, blurb);
    btn.addEventListener('click', () => {
      const r = recycleLine(state, id);
      if (r.ok) {
        status.text = `Recycled the line: ${def.name} Lv ${r.level}. Shop, credits, doctrine and contracts reset; blueprints kept.`;
        sound('upgrade');
        pop(btn);
        if (svg) burst(svg, 355, 100, { color: '#ffcf7a', count: 12, spread: 40 });
      } else {
        status.text = `Recycling unavailable: ${r.reason}.`;
        sound('tap');
      }
      notify();
      render();
    });
    bpGrid.append(btn);
    bpEls[id] = { btn, name, blurb };
  }
  bpBox.append(bpHead, bpGrid);

  root.append(head, viz, contractBox, grid, shop, docBox, bpBox, statusEl);

  let prevContracts = state.contracts ?? 0;

  function render() {
    const box = caps(state);
    const cap = capacity(state);
    const st = stageState(state, box);

    creditsEl.textContent = fmt(state.credits);
    lifeEl.textContent = `shipped ${fmt(state.totals.shipped)} · earned ${fmt(state.totals.credits)}`;

    const contracts = state.contracts ?? 0;
    const contract = contractAt(contracts);
    const runShipped = runShippedOf(state);
    const previousGoal = contracts > 0 ? contractAt(contracts - 1).goal : 0;
    const contractProgress = Math.max(0, Math.min(1,
      (runShipped - previousGoal) / Math.max(1, contract.goal - previousGoal)));
    contractTitle.textContent = `Contract ${contracts + 1} · deliver ${fmt(contract.goal)} parts`;
    contractText.textContent = `${fmt(runShipped)} shipped this run · +${fmt(contract.reward)} credits`;
    contractFill.style.width = (contractProgress * 100).toFixed(1) + '%';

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
      const level = levelOf(state, kind);
      const price = costOf(kind, level);
      cost.textContent = `Lv ${level} · ${fmt(price)} credits`;
      btn.disabled = state.credits + 1e-9 < price;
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

    if (contracts > prevContracts) {
      let reward = 0;
      for (let i = prevContracts; i < contracts; i++) reward += contractAt(i).reward;
      status.text = contracts === 1 && reward > 0
        ? `Contract delivered (+${fmt(reward)} credits bonus).`
        : `${contracts} contracts delivered (+${fmt(reward)} credits).`;
      sound('contract');
      pop(creditsEl);
      if (svg) {
        burst(svg, 505, 104, { color: '#ffcf7a', count: 10, spread: 44 });
        floatText(svg, 505, 78, `+${fmt(reward)} cr`, { color: '#ffcf7a', size: 16 });
      }
    }
    prevContracts = contracts;

    const bp = blueprintsOf(state);
    const canRecycle = contracts >= PRESTIGE_CONTRACTS;
    bpNote.textContent = canRecycle
      ? `Ready — recycling resets shop, credits, doctrine and contracts; keeps blueprints and lifetime totals.`
      : `Clear Contract ${PRESTIGE_CONTRACTS} to unlock recycling (resets the run for a permanent blueprint).`;
    for (const id of Object.keys(BLUEPRINTS)) {
      const def = BLUEPRINTS[id];
      const refs = bpEls[id];
      refs.name.textContent = `${def.name} · Lv ${bp[id]}`;
      refs.blurb.textContent = def.blurb;
      refs.btn.disabled = !canRecycle;
      refs.btn.setAttribute('data-chosen', 'false');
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
  recycleLine,
  contractAt,
  PRESTIGE_CONTRACTS,
  capacity,
  caps,
};

export default game;
