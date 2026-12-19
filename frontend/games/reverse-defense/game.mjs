// Stick Swarm — an automatic reverse tower defense idler.
import { sound, floatText, burst, shake, pop } from '../effects.mjs';
import { SPRITE_SHEET, STICK_SPRITE } from '../sprites.mjs';

// Each fort exposes two approaches: the upper lane is shorter and the lower
// lane is longer. Guard strength alternates between forts so every base asks
// for a fresh lane read (×0.4 light vs ×4 heavy) instead of one global best.
const BASES = [
  // Each fort has one light and one heavy guard lane; the safe lane alternates
  // between forts, so players read the ×guard markers and switch routes. Heavy
  // guard is deliberately lethal (~4x base DPS) while light is near-free.
  { hp: 550, dps: 5, x: 340, farm: 0.8, guards: [0.4, 4] },
  { hp: 1900, dps: 10, x: 490, farm: 3, guards: [4, 0.4] },
  { hp: 6000, dps: 17, x: 640, farm: 10, guards: [0.4, 4] },
  { hp: 16000, dps: 28, x: 780, farm: 24, guards: [4, 0.4] },
  { hp: 40000, dps: 45, x: 900, farm: 48, boss: true, guards: [4, 0.55] },
];
const LANE_DX = [-45, 70];
const UPGRADES = [
  { key: "swarm", name: "Runners", desc: "spawn faster", base: 15, growth: 2.0 },
  { key: "escort", name: "Shield escorts", desc: "more and tougher", base: 30, growth: 2.15 },
  { key: "blades", name: "Blades", desc: "hit harder", base: 20, growth: 2.05 },
  { key: "plating", name: "Plating", desc: "survive longer", base: 25, growth: 2.1 },
  { key: "pace", name: "Pace", desc: "walk faster", base: 40, growth: 2.35 },
  { key: "banner", name: "War banner", desc: "captains + stronger rally", base: 35, growth: 2.1 },
];
const FORMATIONS = {
  swarm: { label: 'Swarm', blurb: 'balanced — no modifiers' },
  phalanx: { label: 'Shieldwall', blurb: '+35% HP, -10% speed' },
  vanguard: { label: 'Vanguard', blurb: '+15% damage, +2% speed, -18% HP' },
};
const DT = 0.1;
const MAX_UNITS = 180;
const FARM_CAP = 8 * 3600;
const LANE_Y = [150, 270];
const UNIT_SCALE = 1.3;

const costOf = (state, u) => Math.ceil(u.base * Math.pow(u.growth, lv(state, u.key)));
const lv = (state, key) => (Number.isFinite(state.upgrades?.[key]) ? state.upgrades[key] : 0);
const fmtGuard = (g) => `×${g >= 2 ? Math.round(g) : g.toFixed(1)}`;
const laneTarget = (base, lane) => {
  if (!base) return 0;
  if (base.boss) return lane === 0 ? 885 : 950;
  return base.x + LANE_DX[lane];
};
const laneMod = (base, lane) => (base && base.guards ? base.guards[lane] : 1);
const spawnInterval = (state) => Math.max(0.5, 1.7 * Math.pow(0.87, lv(state, 'swarm')));
const shieldEvery = (state) => Math.max(2, 5 - lv(state, 'escort'));
const farmRate = (state) => (state.farm ? BASES[state.farm - 1].farm : 0);

const RALLY_BASE = { seconds: 5, cooldown: 24, speed: 1.35, dmg: 1.25 };
function rallyPlan(state) {
  const b = lv(state, 'banner');
  return {
    seconds: RALLY_BASE.seconds + b,
    cooldown: Math.max(12, RALLY_BASE.cooldown - 2 * b),
    speed: RALLY_BASE.speed + 0.08 * b,
    dmg: RALLY_BASE.dmg + 0.15 * b,
  };
}

/** Active ability: brief charge. Returns false while cooling down. */
export function rally(state) {
  if (state.victory || (state.rallyCd ?? 0) > 0) return false;
  const plan = rallyPlan(state);
  state.rallyT = plan.seconds;
  state.rallyCd = plan.cooldown;
  return true;
}

function makeState() {
  return {
    version: 1,
    currency: 0,
    upgrades: { swarm: 0, escort: 0, blades: 0, plating: 0, pace: 0, banner: 0 },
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
    formation: 'swarm',
    rallyT: 0,
    rallyCd: 0,
    victory: false,
    lastClear: 0,
    lastOffline: null,
  };
}

function spawnUnit(state) {
  const banners = lv(state, "banner");
  const isCaptain = banners > 0 && state.spawnCount > 0 && state.spawnCount % 7 === 6;
  const every = shieldEvery(state);
  const kind = isCaptain ? "captain" : (lv(state, "escort") > 0 && state.spawnCount % every === every - 1 ? "shield" : "runner");
  const lane = state.route === 'short' ? 0 : state.route === 'long' ? 1 : state.spawnCount % 2;
  const plating = lv(state, "plating");
  const blades = lv(state, "blades");
  const form = state.formation === 'phalanx' ? 'phalanx' : state.formation === 'vanguard' ? 'vanguard' : 'swarm';
  const formHp = form === 'phalanx' ? 1.35 : form === 'vanguard' ? 0.82 : 1;
  const formDmg = form === 'vanguard' ? 1.15 : 1;
  const formSpeed = form === 'phalanx' ? 0.9 : form === 'vanguard' ? 1.02 : 1;
  const baseHp = kind === "captain"
    ? 44 + plating * 18
    : kind === "shield"
      ? 50 + plating * 20 + lv(state, "escort") * 15
      : 18 + plating * 10;
  const hp = baseHp * formHp;
  state.spawnCount += 1;
  state.units.push({
    id: state.nextId++,
    kind,
    lane,
    x: 80,
    hp,
    maxHp: hp,
    dmg: (kind === "captain" ? 2.6 + blades * 0.9 : kind === "shield" ? 0.7 + blades * 0.3 : 1.2 + blades * 0.5) * formDmg,
    atk: 0,
    speed: (kind === "shield" ? 30 : kind === "captain" ? 38 : 46) * (1 + lv(state, "pace") * 0.08) * formSpeed,
  });
}

function takeDamage(units, lane, pool, inRange) {
  const order = (k) => (k === "shield" ? 0 : k === "captain" ? 1 : 2);
  const candidates = units
    .filter((u) => u.lane === lane && u.hp > 0 && u.x >= inRange)
    .sort((a, b) => order(a.kind) - order(b.kind) || b.x - a.x);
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
  const rallyOn = (state.rallyT ?? 0) > 0;
  state.rallyCd = Math.max(0, (state.rallyCd ?? 0) - dt);
  state.rallyT = Math.max(0, (state.rallyT ?? 0) - dt);
  const plan = rallyPlan(state);
  const speedMod = rallyOn ? plan.speed : 1;
  const dmgMod = rallyOn ? plan.dmg : 1;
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
    // One fort, one damage pool: split between any lanes that currently have
    // attackers in range (so alternating routes never doubles incoming fire).
    const lanesInRange = [];
    for (let lane = 0; lane < 2; lane++) {
      const inRange = laneTarget(base, lane) - 155;
      if (state.units.some((u) => u.lane === lane && u.hp > 0 && u.x >= inRange)) lanesInRange.push(lane);
    }
    const laneShare = lanesInRange.length || 1;
    for (const lane of lanesInRange) {
      takeDamage(state.units, lane, base.dps * laneMod(base, lane) * dt / laneShare, laneTarget(base, lane) - 155);
    }
  }
  for (const u of state.units) {
    if (u.hp <= 0 || state.victory) continue;
    const liveBase = state.target ? BASES[state.target - 1] : null;
    const goal = laneTarget(liveBase, u.lane);
    if (!liveBase || u.x < goal) {
      u.x = Math.min(goal || 980, u.x + u.speed * speedMod * dt);
    } else {
      u.atk -= dt;
      while (u.atk <= 0) {
        const wasCleared = state.cleared;
        state.baseHp -= u.dmg * dmgMod;
        state.currency += u.dmg * dmgMod * 0.35;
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
    return `+${gain} salvage. Scout tip: read each fort's ×guard markers — the light lane alternates between upper and lower.`;
  },
  laneGuards(state) {
    const base = state.target ? BASES[state.target - 1] : null;
    return base?.guards ? [...base.guards] : [1, 1];
  },
  formations: FORMATIONS,
  mount(root, state, { changed }) {
    root.classList.add("stick-swarm");
    root.innerHTML = `${SPRITE_SHEET}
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
      <div class="ss-route" aria-label="Formation">
        <button type="button" data-formation="swarm">Swarm</button>
        <button type="button" data-formation="phalanx">Shieldwall</button>
        <button type="button" data-formation="vanguard">Vanguard</button>
      </div>
      <p class="ss-order"></p>
      <div class="ss-actions">
        <button type="button" class="ss-rally" data-rally>Rally!</button>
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
    const orders = root.querySelectorAll('[data-formation]');
    const orderNote = $('.ss-order');
    const rallyBtn = $('[data-rally]');
    const scene = $('.ss-scene');
    const SVGNS = "http://www.w3.org/2000/svg";
    const unitEls = new Map();

    for (let i = 0; i < BASES.length; i++) {
      const b = BASES[i];
      const g = document.createElementNS(SVGNS, "g");
      g.setAttribute("class", `ss-base${b.boss ? " ss-boss" : ""}`);
      g.dataset.base = String(i + 1);
      const x = b.boss ? 915 : b.x;
      const guard0 = b.guards ? fmtGuard(b.guards[0]) : '';
      const guard1 = b.guards ? fmtGuard(b.guards[1]) : '';
      const laneLabels = b.guards
        ? `<text x="${laneTarget(b, 0)}" y="138" class="ss-lanelabel ss-guard">${b.boss ? 'SHORT ' : ''}${guard0}</text>
           <text x="${laneTarget(b, 1)}" y="258" class="ss-lanelabel ss-guard">${b.boss ? 'LONG ' : ''}${guard1}</text>`
        : '';
      g.innerHTML = b.boss
        ? `<rect x="${x - 58}" y="86" width="116" height="238" class="ss-tower"/>
           <rect x="${x - 58}" y="86" width="20" height="20" class="ss-tower"/><rect x="${x - 20}" y="86" width="20" height="20" class="ss-tower"/><rect x="${x + 18}" y="86" width="20" height="20" class="ss-tower"/>
           <text x="${x}" y="215" class="ss-num">5</text>${laneLabels}`
        : `<rect x="${x - 26}" y="108" width="52" height="212" class="ss-tower"/>
           <rect x="${x - 26}" y="108" width="13" height="14" class="ss-tower"/><rect x="${x - 6}" y="108" width="13" height="14" class="ss-tower"/><rect x="${x + 14}" y="108" width="13" height="14" class="ss-tower"/>
           <text x="${x}" y="234" class="ss-num">${i + 1}</text>${laneLabels}`;
      baseLayer.append(g);
    }

    UPGRADES.forEach((u) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ss-up";
      btn.innerHTML = `<span class="ss-upname">${u.name}</span><span class="ss-uplevel"></span><span class="ss-upcost"></span><small>${u.desc}</small>`;
      btn.addEventListener("click", () => {
        const cost = costOf(state, u);
        if (state.currency < cost) { sound('tap'); return; }
        state.currency -= cost;
        state.upgrades[u.key] = lv(state, u.key) + 1;
        sound('buy');
        pop(btn);
        floatText(scene, 500, 74, `-${cost}`, { color: '#efba70', size: 14, dur: 760 });
        changed();
        render();
      });
      ups.append(btn);
    });

    for (const route of routes) route.addEventListener('click', () => {
      state.route = route.dataset.route;
      sound('tap');
      changed();
      render();
    });
    for (const order of orders) order.addEventListener('click', () => {
      state.formation = order.dataset.formation;
      sound('tap');
      changed();
      render();
    });

    rallyBtn.addEventListener('click', () => {
      if (!rally(state)) { sound('tap'); return; }
      sound('rally');
      pop(rallyBtn);
      burst(scene, 90, 200, { color: '#efba70', count: 10, spread: 48 });
      floatText(scene, 190, 190, 'Rally!', { color: '#efba70', size: 16 });
      changed();
      render();
    });

    const makeUnit = (u) => {
      const g = document.createElementNS(SVGNS, "g");
      g.setAttribute("class", `ss-unit ss-${u.kind}`);
      g.innerHTML = `<g class="ss-body"><use href="#${STICK_SPRITE[u.kind] || STICK_SPRITE.runner}"/></g>`;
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
      const laneNote = base?.guards
        ? ` Upper ×${base.guards[0] >= 2 ? Math.round(base.guards[0]) : base.guards[0].toFixed(1)} (short) · Lower ×${base.guards[1] >= 2 ? Math.round(base.guards[1]) : base.guards[1].toFixed(1)} (long).`
        : "";
      live.textContent = state.victory
        ? `The boss fort is held. Farm base 5 offline at ${farmRate(state)}/s.`
        : `${state.units.length} stick figures marching.${laneNote} ${state.farm ? `Best farm: base ${state.farm}.` : "No base cleared yet."}`;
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
        const level = lv(state, u.key);
        btn.disabled = state.currency < cost;
        btn.querySelector(".ss-uplevel").textContent = `Lv ${level}`;
        btn.querySelector(".ss-upcost").textContent = `${cost} salvage`;
      }
      for (const route of routes) {
        const id = route.dataset.route;
        route.setAttribute('aria-pressed', String(id === (state.route ?? 'split')));
        if (!base?.guards) {
          route.textContent = id === 'split' ? 'Split lanes' : id === 'short' ? 'Upper lane' : 'Lower lane';
          route.title = '';
          continue;
        }
        const shortLight = base.guards[0] <= base.guards[1];
        if (id === 'split') {
          route.textContent = 'Split lanes';
          route.title = 'Alternate both lanes (shares the fort damage pool, so weaker than focusing)';
        } else if (id === 'short') {
          const duty = `${shortLight ? 'light' : 'heavy'} guard ${fmtGuard(base.guards[0])}`;
          route.textContent = `Upper · ${shortLight ? 'light' : 'heavy'} ${fmtGuard(base.guards[0])}`;
          route.title = `Upper lane: shorter, ${duty}`;
        } else {
          const duty = `${shortLight ? 'heavy' : 'light'} guard ${fmtGuard(base.guards[1])}`;
          route.textContent = `Lower · ${shortLight ? 'heavy' : 'light'} ${fmtGuard(base.guards[1])}`;
          route.title = `Lower lane: longer, ${duty}`;
        }
      }
      const order = state.formation === 'phalanx' ? 'phalanx' : state.formation === 'vanguard' ? 'vanguard' : 'swarm';
      const orderDef = FORMATIONS[order];
      orderNote.textContent = `Order: ${orderDef.label} — ${orderDef.blurb}.`;
      for (const btn of orders) {
        btn.setAttribute('aria-pressed', String(btn.dataset.formation === order));
        btn.title = FORMATIONS[btn.dataset.formation].blurb;
      }
      const cd = state.rallyCd ?? 0;
      const rallyT = state.rallyT ?? 0;
      rallyBtn.disabled = state.victory || cd > 0;
      rallyBtn.textContent = rallyT > 0 ? `Rally active ${rallyT.toFixed(1)}s` : cd > 0 ? `Rally in ${Math.ceil(cd)}s` : 'Rally!';
      rallyBtn.classList.toggle('ss-rally-on', rallyT > 0);
      const seen = new Set();
      for (const u of state.units) {
        seen.add(u.id);
        let g = unitEls.get(u.id);
        if (!g) {
          g = makeUnit(u);
          unitEls.set(u.id, g);
        }
        g.setAttribute("transform", `translate(${u.x.toFixed(1)},${LANE_Y[u.lane]}) scale(${UNIT_SCALE})`);
        g.style.opacity = String(Math.max(0.25, u.hp / u.maxHp));
      }
      for (const [id, g] of unitEls) {
        if (!seen.has(id)) {
          g.remove();
          unitEls.delete(id);
        }
      }
      emitFx();
    }

    // View-side diffing for feedback: the simulation stays pure; render notices
    // what moved/died/cleared since the last frame and throws juice.
    let prevFx = null;
    function emitFx() {
      const unitMap = new Map(state.units.map(u => [u.id, { hp: u.hp, x: u.x, y: LANE_Y[u.lane], kind: u.kind }]));
      const base = state.target ? BASES[state.target - 1] : null;
      const now = { hp: state.baseHp, cleared: state.cleared, victory: state.victory, units: unitMap, time: state.time };
      const prev = prevFx;
      if (prev) {
        let hitShown = 0;
        for (const u of state.units) {
          const old = prev.units.get(u.id);
          if (old && u.hp < old.hp - 0.05 && hitShown < 3) {
            floatText(scene, u.x, LANE_Y[u.lane] - 50, String(Math.max(1, Math.round(old.hp - u.hp))), { size: 11, color: '#d99a6c', dur: 560 });
            hitShown++;
          }
        }
        if (!state.victory && state.cleared === prev.cleared && state.baseHp < prev.hp - 0.05 && base) {
          speedAttack(prev);
        }
        if (state.cleared > prev.cleared) {
          const px = base ? (base.boss ? 915 : base.x) : 500;
          sound('clear');
          burst(scene, px, 210, { color: '#efba70', count: 12, spread: 54 });
          floatText(scene, px, 180, `Base ${state.cleared} broken!`, { color: '#f7ecd5', size: 16, dur: 1200 });
        }
        if (state.victory && !prev.victory) {
          sound('victory');
          shake(root);
          burst(scene, 915, 190, { color: '#efba70', count: 18, spread: 74 });
        }
        const dead = [];
        if (!state.victory) {
          for (const [id, old] of prev.units) {
            if (!unitMap.has(id)) dead.push(old);
          }
          if (dead.length) {
            for (const d of dead.slice(0, 3)) burst(scene, d.x, d.y - 26, { color: '#b56d46', count: 5, spread: 22, r: 1.8 });
            sound('hit');
          }
        }
      }
      prevFx = now;
    }

    let lastAttackSound = -10;
    function speedAttack() {
      if (state.time - lastAttackSound > 0.5) {
        lastAttackSound = state.time;
        sound('hit');
      }
    }

    render();
    return { render };
  },
};
