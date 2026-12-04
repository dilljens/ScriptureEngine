// Stick Swarm — an automatic reverse tower defense idler.
const BASES = [
  { hp: 550, dps: 5, x: 340, farm: 0.8 },
  { hp: 1900, dps: 10, x: 490, farm: 3 },
  { hp: 6000, dps: 17, x: 640, farm: 10 },
  { hp: 16000, dps: 28, x: 780, farm: 24 },
  { hp: 40000, dps: 45, x: 900, farm: 48, boss: true },
];
const UPGRADES = [
  { key: "swarm", name: "Runners", desc: "spawn faster", base: 15, growth: 1.6 },
  { key: "escort", name: "Shield escorts", desc: "more and tougher", base: 30, growth: 1.75 },
  { key: "blades", name: "Blades", desc: "hit harder", base: 20, growth: 1.65 },
  { key: "plating", name: "Plating", desc: "survive longer", base: 25, growth: 1.7 },
  { key: "pace", name: "Pace", desc: "walk faster", base: 40, growth: 1.9 },
];
const DT = 0.1;
const MAX_UNITS = 180;
const FARM_CAP = 8 * 3600;
const LANE_Y = [150, 270];

const costOf = (state, u) => Math.ceil(u.base * Math.pow(u.growth, state.upgrades[u.key]));
const laneTarget = (base, lane) => (base && base.boss ? (lane === 0 ? 885 : 950) : base ? base.x : 0);
const laneMod = (base, lane) => (base && base.boss ? (lane === 0 ? 1.7 : 0.55) : 1);
const spawnInterval = (state) => Math.max(0.5, 1.7 * Math.pow(0.87, state.upgrades.swarm));
const shieldEvery = (state) => Math.max(2, 5 - state.upgrades.escort);
const farmRate = (state) => (state.farm ? BASES[state.farm - 1].farm : 0);

function makeState() {
  return {
    version: 1,
    currency: 0,
    upgrades: { swarm: 0, escort: 0, blades: 0, plating: 0, pace: 0 },
    cleared: 0,
    farm: 0,
    target: 1,
    baseHp: BASES[0].hp,
    units: [],
    nextId: 0,
    spawnTimer: 1,
    spawnCount: 0,
    time: 0,
    acc: 0,
    route: 'split',
    victory: false,
    lastClear: 0,
    lastOffline: null,
  };
}

function spawnUnit(state) {
  const kind = state.upgrades.escort > 0 && state.spawnCount % shieldEvery(state) === shieldEvery(state) - 1 ? "shield" : "runner";
  const lane = state.route === 'short' ? 0 : state.route === 'long' ? 1 : state.spawnCount % 2;
  const hp = kind === "shield"
    ? 50 + state.upgrades.plating * 20 + state.upgrades.escort * 15
    : 18 + state.upgrades.plating * 10;
  state.spawnCount += 1;
  state.units.push({
    id: state.nextId++,
    kind,
    lane,
    x: 80,
    hp,
    maxHp: hp,
    dmg: kind === "shield" ? 0.7 + state.upgrades.blades * 0.3 : 1.2 + state.upgrades.blades * 0.5,
    atk: 0,
    speed: (kind === "shield" ? 30 : 46) * (1 + state.upgrades.pace * 0.08),
  });
}

function takeDamage(units, lane, pool, inRange) {
  const candidates = units
    .filter((u) => u.lane === lane && u.hp > 0 && u.x >= inRange)
    .sort((a, b) => (a.kind === b.kind ? b.x - a.x : a.kind === "shield" ? -1 : 1));
  for (const u of candidates) {
    if (pool <= 0) break;
    const hit = Math.min(pool, u.hp);
    u.hp -= hit;
    pool -= hit;
  }
}

function clearBase(state) {
  state.cleared += 1;
  state.farm = state.cleared;
  state.lastClear = state.cleared;
  if (state.cleared >= BASES.length) {
    state.victory = true;
    state.target = 0;
    state.baseHp = 0;
    state.units = [];
    return;
  }
  state.target = state.cleared + 1;
  state.baseHp = BASES[state.cleared].hp;
  // survivors keep their ground and turn on the next fort
}

function step(state, dt) {
  state.time += dt;
  state.currency += farmRate(state) * dt;
  const base = state.target ? BASES[state.target - 1] : null;
  if (!state.victory && base) {
    if (state.units.length < MAX_UNITS) {
      state.spawnTimer -= dt;
      if (state.spawnTimer <= 0) {
        spawnUnit(state);
        state.spawnTimer += spawnInterval(state);
      }
    } else state.spawnTimer = Math.min(state.spawnTimer, spawnInterval(state));
    for (let lane = 0; lane < 2; lane++) takeDamage(state.units, lane, base.dps * laneMod(base, lane) * dt, laneTarget(base, lane) - 155);
  }
  for (const u of state.units) {
    if (u.hp <= 0 || state.victory) continue;
    const liveBase = state.target ? BASES[state.target - 1] : null;
    const goal = laneTarget(liveBase, u.lane);
    if (!liveBase || u.x < goal) {
      u.x = Math.min(goal || 980, u.x + u.speed * dt);
    } else {
      u.atk -= dt;
      while (u.atk <= 0) {
        const wasCleared = state.cleared;
        state.baseHp -= u.dmg;
        state.currency += u.dmg * 0.35;
        if (state.baseHp <= 0 && state.cleared === wasCleared) clearBase(state);
        u.atk += 1.1;
        if (state.victory) break;
      }
    }
  }
  state.units = state.units.filter((u) => u.hp > 0 && !state.victory);
}

function advance(state, seconds, { offline = false, keepAttempt = false } = {}) {
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  if (offline) {
    const capped = Math.min(seconds, FARM_CAP);
    const dropped = !keepAttempt && (state.units.length > 0 || (state.target > 0 && state.baseHp < BASES[state.target - 1].hp));
    if (dropped) {
      state.units = [];
      if (state.target > 0) state.baseHp = BASES[state.target - 1].hp;
      state.spawnTimer = 0.8;
      state.acc = 0;
    }
    const gained = farmRate(state) * capped;
    state.currency += gained;
    state.lastOffline = { seconds: Math.round(capped), gained, dropped };
    return;
  }
  state.acc = (state.acc ?? 0) + seconds;
  const steps = Math.min(3600, Math.floor(state.acc / DT + 1e-9));
  state.acc = Math.max(0, state.acc - steps * DT);
  for (let i = 0; i < steps; i++) step(state, DT);
}

export const game = {
  title: "Stick Swarm",
  create: makeState,
  advance,
  snapshot(state) {
    return { currency: Math.floor(state.currency), currencyLabel: "salvage" };
  },
  rewardStudy(state) {
    const gain = 5 + state.cleared * 3;
    state.currency += gain;
    return `+${gain} salvage. Scout tip: at the boss fort, the lower lane is longer but less defended.`;
  },
  mount(root, state, { changed }) {
    root.classList.add("stick-swarm");
    root.innerHTML = `
      <div class="ss-top">
        <p class="ss-sub">They march on their own. You upgrade the spawner.</p>
        <div class="ss-wallet"><span class="ss-amount">0</span><span class="ss-label">salvage</span></div>
      </div>
      <div class="ss-statusline">
        <span class="ss-target">Base 1</span>
        <div class="ss-progress" role="progressbar" aria-label="Target gate" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div>
        <span class="ss-pct">100%</span>
      </div>
      <svg class="ss-scene" viewBox="0 0 1000 400" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Stick figures marching across graph paper">
        <defs>
          <pattern id="ss-grid" width="20" height="20" patternUnits="userSpaceOnUse">
            <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#c7d8cf" stroke-width="1"/>
          </pattern>
        </defs>
        <rect width="1000" height="400" fill="url(#ss-grid)"/>
        <line x1="0" y1="150" x2="1000" y2="150" class="ss-lane"/>
        <line x1="0" y1="270" x2="1000" y2="270" class="ss-lane"/>
        <g class="ss-fort">
          <rect x="30" y="112" width="58" height="208" class="ss-wall"/>
          <rect x="30" y="112" width="14" height="16" class="ss-wall"/><rect x="52" y="112" width="14" height="16" class="ss-wall"/><rect x="74" y="112" width="14" height="16" class="ss-wall"/>
          <path d="M88 132 L88 96 L112 108 L88 120" class="ss-flag"/>
          <text x="59" y="240" class="ss-fortlabel">SWARM</text>
        </g>
        <g class="ss-bases"></g>
        <g class="ss-units"></g>
      </svg>
      <p class="ss-live"></p>
      <p class="ss-offline"></p>
      <div class="ss-route" aria-label="Approach lanes">
        <button type="button" data-route="split">Split lanes</button>
        <button type="button" data-route="short">Upper lane</button>
        <button type="button" data-route="long">Lower lane</button>
      </div>
      <div class="ss-ups"></div>`;

    const $ = (s) => root.querySelector(s);
    const wallet = $(".ss-amount");
    const targetEl = $(".ss-target");
    const pctEl = $(".ss-pct");
    const bar = $(".ss-progress");
    const live = $(".ss-live");
    const offlineEl = $(".ss-offline");
    const unitLayer = $(".ss-units");
    const baseLayer = $(".ss-bases");
    const ups = $(".ss-ups");
    const routes = root.querySelectorAll('[data-route]');
    const SVGNS = "http://www.w3.org/2000/svg";
    const unitEls = new Map();

    for (let i = 0; i < BASES.length; i++) {
      const b = BASES[i];
      const g = document.createElementNS(SVGNS, "g");
      g.setAttribute("class", `ss-base${b.boss ? " ss-boss" : ""}`);
      g.dataset.base = String(i + 1);
      const x = b.boss ? 915 : b.x;
      g.innerHTML = b.boss
        ? `<rect x="${x - 58}" y="86" width="116" height="238" class="ss-tower"/>
           <rect x="${x - 58}" y="86" width="20" height="20" class="ss-tower"/><rect x="${x - 20}" y="86" width="20" height="20" class="ss-tower"/><rect x="${x + 18}" y="86" width="20" height="20" class="ss-tower"/>
           <text x="${x}" y="215" class="ss-num">5</text>
           <text x="${laneTarget(b, 0)}" y="138" class="ss-lanelabel">SHORT</text>
           <text x="${laneTarget(b, 1)}" y="258" class="ss-lanelabel">LONG</text>`
        : `<rect x="${x - 26}" y="108" width="52" height="212" class="ss-tower"/>
           <rect x="${x - 26}" y="108" width="13" height="14" class="ss-tower"/><rect x="${x - 6}" y="108" width="13" height="14" class="ss-tower"/><rect x="${x + 14}" y="108" width="13" height="14" class="ss-tower"/>
           <text x="${x}" y="234" class="ss-num">${i + 1}</text>`;
      baseLayer.append(g);
    }

    UPGRADES.forEach((u) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ss-up";
      btn.innerHTML = `<span class="ss-upname">${u.name}</span><span class="ss-uplevel"></span><span class="ss-upcost"></span><small>${u.desc}</small>`;
      btn.addEventListener("click", () => {
        const cost = costOf(state, u);
        if (state.currency < cost) return;
        state.currency -= cost;
        state.upgrades[u.key] += 1;
        changed();
        render();
      });
      ups.append(btn);
    });

    for (const route of routes) route.addEventListener('click', () => {
      state.route = route.dataset.route;
      changed();
    });

    const makeUnit = (u) => {
      const g = document.createElementNS(SVGNS, "g");
      g.setAttribute("class", `ss-unit ss-${u.kind}`);
      g.innerHTML = `<g class="ss-body">
        <circle cx="0" cy="-27" r="5"/>
        <line x1="0" y1="-22" x2="0" y2="-10"/>
        <line x1="-7" y1="-17" x2="7" y2="-13"/>
        <line class="ss-legA" x1="0" y1="-10" x2="-6" y2="0"/>
        <line class="ss-legB" x1="0" y1="-10" x2="7" y2="-1"/>
        ${u.kind === "shield" ? '<path d="M5 -25 L13 -21 L13 -11 L5 -6 Z" class="ss-shield"/>' : "<!-- runner -->"}
      </g>`;
      unitLayer.append(g);
      return g;
    };

    function render() {
      wallet.textContent = String(Math.floor(state.currency));
      const base = state.target ? BASES[state.target - 1] : null;
      const pct = base ? Math.max(0, Math.min(100, (state.baseHp / base.hp) * 100)) : 0;
      targetEl.textContent = state.victory ? "Base 5 secured" : state.cleared ? `Base ${state.target} · ${state.cleared} cleared` : "Base 1 · probing";
      bar.setAttribute("aria-valuenow", String(Math.round(pct)));
      bar.style.setProperty("--ss-progress", `${pct}%`);
      pctEl.textContent = state.victory ? "farm" : `${Math.ceil(pct)}%`;
      live.textContent = state.victory
        ? `The boss fort is held. Farm base 5 offline at ${farmRate(state)}/s.`
        : `${state.units.length} stick figures marching. ${state.farm ? `Best farm: base ${state.farm}.` : "No base cleared yet."}`;
      offlineEl.textContent = state.lastOffline
        ? `While away ${Math.round(state.lastOffline.seconds)}s: +${Math.floor(state.lastOffline.gained)} salvage${state.lastOffline.dropped ? " · unfinished push reset to retry" : ""}.`
        : "";
      for (const g of baseLayer.children) {
        const n = Number(g.dataset.base);
        g.classList.toggle("ss-cleared", n <= state.cleared);
        g.classList.toggle("ss-active", n === state.target);
      }
      for (const btn of ups.children) {
        const u = UPGRADES[[...ups.children].indexOf(btn)];
        const cost = costOf(state, u);
        btn.disabled = state.currency < cost;
        btn.querySelector(".ss-uplevel").textContent = `Lv ${state.upgrades[u.key]}`;
        btn.querySelector(".ss-upcost").textContent = `${cost} salvage`;
        btn.setAttribute("aria-label", `${u.name}, level ${state.upgrades[u.key]}, costs ${cost} salvage`);
      }
      for (const route of routes) route.setAttribute('aria-pressed', String(route.dataset.route === (state.route ?? 'split')));
      const seen = new Set();
      for (const u of state.units) {
        seen.add(u.id);
        let g = unitEls.get(u.id);
        if (!g) {
          g = makeUnit(u);
          unitEls.set(u.id, g);
        }
        g.setAttribute("transform", `translate(${u.x.toFixed(1)},${LANE_Y[u.lane]})`);
        g.style.opacity = String(Math.max(0.25, u.hp / u.maxHp));
      }
      for (const [id, g] of unitEls) {
        if (!seen.has(id)) {
          g.remove();
          unitEls.delete(id);
        }
      }
    }

    render();
    return { render };
  },
};
