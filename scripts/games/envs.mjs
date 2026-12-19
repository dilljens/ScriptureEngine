// Headless environments around the vendored Idle Lab simulations.
// Every environment exposes a deterministic state machine plus a fixed action
// list so heuristic bots, tabular Q-learning and CEM policy search all speak
// the same interface. Nothing here mutates saves or touches the DOM.

import { game as factory, contractAt } from '../../frontend/games/factory/game.mjs'
import * as defense from '../../frontend/games/defense/game.mjs'
import { game as swarm, rally as swarmRally } from '../../frontend/games/reverse-defense/game.mjs'

export const clone = (state) => JSON.parse(JSON.stringify(state))
export const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))

// ---------- shared helpers ----------

export function seededRng(seed = 1) {
  let s = (seed >>> 0) || 1
  return () => {
    s = (s + 0x6D2B79F5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makeAction(id, label, can, apply) {
  return { id, label, can, apply }
}

// =====================================================================
// Orbital Junkyard (factory)
// =====================================================================

const FACTORY_UPGRADES = {
  tugs: { label: 'Tug fleet', base: 18 },
  sorter: { label: 'Sorting rig', base: 30 },
  processor: { label: 'Furnace line', base: 45 },
  bins: { label: 'Cargo bays', base: 26 },
}
const FACTORY_DOCTRINE_UNLOCK = 60

export function factoryCost(state, kind) {
  const level = state.levels?.[kind] ?? 1
  return Math.ceil(FACTORY_UPGRADES[kind].base * Math.pow(1.6, level - 1))
}

export function factoryRate(state, doctrine = state.doctrine) {
  const lv = (k) => state.levels?.[k] ?? 1
  const extract = doctrine === 'haul' ? 1.6 : doctrine === 'assay' ? 1 : 1
  const value = doctrine === 'haul' ? 1.8 : doctrine === 'assay' ? 2.6 : 2
  const shipMul = doctrine === 'assay' ? 0.7 : 1
  const foundry = Number.isFinite(state.blueprints?.foundry) ? state.blueprints.foundry : 0
  const logistics = Number.isFinite(state.blueprints?.logistics) ? state.blueprints.logistics : 0
  const yieldPerParts = 0.7 + 0.06 * (lv('bins') - 1)
  const gather = 0.5 * lv('tugs') * extract * (1 + 0.20 * logistics)
  const sort = 0.9 * lv('sorter')
  const ship = 0.55 * lv('processor') * shipMul
  const partsPerSec = Math.min(gather, sort, ship / yieldPerParts) * yieldPerParts
  return partsPerSec * value * (1 + 0.12 * foundry)
}

function buildFactoryActions() {
  const actions = []
  for (const kind of Object.keys(FACTORY_UPGRADES)) {
    actions.push(makeAction(`buy:${kind}`, `Buy ${FACTORY_UPGRADES[kind].label}`,
      (s) => s.credits + 1e-9 >= factoryCost(s, kind),
      (s) => factory.upgrade(s, kind).ok))
  }
  for (const id of ['haul', 'assay']) {
    actions.push(makeAction(`doctrine:${id}`, `Choose ${id} doctrine`,
      (s) => !s.doctrine && s.credits + 1e-9 >= FACTORY_DOCTRINE_UNLOCK,
      (s) => factory.chooseDoctrine(s, id).ok))
  }
  for (const id of ['foundry', 'logistics']) {
    actions.push(makeAction(`recycle:${id}`, `Recycle for ${id} blueprint`,
      (s) => (s.contracts ?? 0) >= factory.PRESTIGE_CONTRACTS,
      (s) => factory.recycleLine(s, id).ok))
  }
  actions.push(makeAction('wait', 'Wait', () => true, () => true))
  return actions
}

export const factoryEnv = {
  id: 'factory',
  title: 'Orbital Junkyard',
  horizon: 300,
  dt: 1,
  create: () => factory.create(),
  advance: (state, dt) => factory.advance(state, dt),
  actions: buildFactoryActions(),
  score: (state) => state.totals.credits,
  milestone: (state) => ({
    contracts: state.contracts ?? 0,
    nextContract: contractAt(state.contracts ?? 0),
  }),
  metrics: (state, elapsed) => ({
    score: Math.round(state.totals.credits * 100) / 100,
    earned: Math.round(state.totals.credits * 100) / 100,
    shipped: Math.round(state.totals.shipped * 10) / 10,
    contracts: state.contracts ?? 0,
    cash: Math.round(state.credits * 10) / 10,
    levels: `t${state.levels.tugs ?? 1}/s${state.levels.sorter ?? 1}/p${state.levels.processor ?? 1}/b${state.levels.bins ?? 1}`,
    doctrine: state.doctrine || '—',
    blueprints: `f${state.blueprints?.foundry ?? 0}/l${state.blueprints?.logistics ?? 0}`,
    earnedPerMin: elapsed > 0 ? Math.round((state.totals.credits / elapsed) * 60 * 10) / 10 : 0,
  }),
  // Discretized state for tabular Q-learning.
  stateKey: (state) => {
    const lv = (k) => Math.min(6, state.levels?.[k] ?? 1) - 1
    const creditBucket = Math.min(6, Math.floor(Math.log2(state.credits + 1)))
    const raw = clamp(Math.floor((state.raw / Math.max(1, 10 + 2 * (state.levels?.tugs ?? 1) + 4 * ((state.levels?.bins ?? 1) - 1))) * 3), 0, 2)
    const sorted = clamp(Math.floor((state.sorted / Math.max(1, 8 + 1.5 * (state.levels?.sorter ?? 1) + 4 * ((state.levels?.bins ?? 1) - 1))) * 3), 0, 2)
    const doc = state.doctrine === 'haul' ? 1 : state.doctrine === 'assay' ? 2 : 0
    const contracts = Math.min(4, state.contracts ?? 0)
    const bp = `${Math.min(4, state.blueprints?.foundry ?? 0)}${Math.min(4, state.blueprints?.logistics ?? 0)}`
    return `${creditBucket}|${raw}${sorted}|${lv('tugs')}${lv('sorter')}${lv('processor')}${lv('bins')}|${doc}|${contracts}|${bp}`
  },
  features: (state) => {
    const lv = (k) => Math.min(8, state.levels?.[k] ?? 1) / 8
    const capRaw = 10 + 2 * (state.levels?.tugs ?? 1) + 4 * ((state.levels?.bins ?? 1) - 1)
    const capSorted = 8 + 1.5 * (state.levels?.sorter ?? 1) + 4 * ((state.levels?.bins ?? 1) - 1)
    const c = contractAt(state.contracts ?? 0)
    const prev = (state.contracts ?? 0) > 0 ? contractAt((state.contracts ?? 0) - 1).goal : 0
    const runShipped = Number.isFinite(state.runShipped) ? state.runShipped : (state.totals?.shipped ?? 0)
    const contractProgress = clamp((runShipped - prev) / Math.max(1, c.goal - prev), 0, 1)
    return [
      1,
      Math.min(1, Math.log2(state.credits + 1) / 12),
      clamp(state.raw / Math.max(1, capRaw), 0, 1),
      clamp(state.sorted / Math.max(1, capSorted), 0, 1),
      lv('tugs'), lv('sorter'), lv('processor'), lv('bins'),
      state.doctrine === 'haul' ? 1 : 0,
      state.doctrine === 'assay' ? 1 : 0,
      contractProgress,
      Math.min(1, (state.contracts ?? 0) / 6),
      Math.min(1, state.totals.credits / 2000),
      Math.min(1, (state.flow?.gather ?? 0) / 4),
      Math.min(1, (state.flow?.sort ?? 0) / 4),
      Math.min(1, (state.flow?.ship ?? 0) / 4),
      factoryRate(state) / Math.max(0.01, factoryRate(state, 'haul')) / 3,
      factoryRate(state) / Math.max(0.01, factoryRate(state, 'assay')) / 3,
      state.credits + 1e-9 >= factoryCost(state, 'tugs') ? 1 : 0,
      Math.min(1, (state.blueprints?.foundry ?? 0) / 4),
      Math.min(1, (state.blueprints?.logistics ?? 0) / 4),
      (state.contracts ?? 0) >= factory.PRESTIGE_CONTRACTS ? 1 : 0,
    ]
  },
}

// =====================================================================
// Mothlight (defense)
// =====================================================================

const DEFENSE_TOWERS = { lamp: 22, beacon: 34, flare: 28 }
const DEFENSE_TOWER_DMG = {
  lamp: { dmg: 7, cd: 0.45, growth: 1.5 },
  beacon: { dmg: 30, cd: 1.7, growth: 1.6 },
  flare: { dmg: 9, cd: 1.05, growth: 1.45 },
}
export const defenseUpgradeCost = (tower) => 18 + 10 * tower.level
export const defenseMaxLevel = 5

function buildDefenseActions() {
  const actions = [
    makeAction('push', 'Push next wave', (s) => !(s.mode === 'push' && s.active), (s) => defense.push(s)),
    makeAction('farm', 'Fall back to farm', (s) => s.mode === 'push', (s) => defense.farm(s)),
  ]
  for (let i = 0; i < 2; i++) {
    for (const type of Object.keys(DEFENSE_TOWERS)) {
      actions.push(makeAction(`fit:${i}:${type}`, `Socket ${i === 0 ? 'A' : 'B'} ${type} (${DEFENSE_TOWERS[type]})`,
        (s) => s.sockets[i]?.tower?.type !== type && s.motes + 1e-9 >= DEFENSE_TOWERS[type],
        (s) => defense.fitTower(s, i, type)))
    }
  }
  for (let i = 0; i < 2; i++) {
    actions.push(makeAction(`upgrade:${i}`, `Upgrade socket ${i === 0 ? 'A' : 'B'}`,
      (s) => {
        const tw = s.sockets[i]?.tower
        return Boolean(tw) && tw.level < defenseMaxLevel && s.motes + 1e-9 >= defenseUpgradeCost(tw)
      },
      (s) => defense.upgrade(s, i)))
    for (const mode of ['first', 'strong']) {
      actions.push(makeAction(`target:${i}:${mode}`, `Target ${mode} on socket ${i === 0 ? 'A' : 'B'}`,
        (s) => Boolean(s.sockets[i]?.tower) && (s.sockets[i].tower.targeting ?? 'first') !== mode,
        (s) => defense.setTargeting(s, i, mode)))
    }
  }
  actions.push(makeAction('wait', 'Wait', () => true, () => true))
  return actions
}

export const defenseEnv = {
  id: 'defense',
  title: 'Mothlight',
  horizon: 360,
  dt: 1,
  create: () => defense.create(),
  advance: (state, dt) => defense.advance(state, dt),
  actions: buildDefenseActions(),
  score: (state) => (state.cleared * 200) + state.motes,
  milestone: (state) => ({ cleared: state.cleared, fails: state.stats.fails }),
  metrics: (state, elapsed) => ({
    score: Math.round((state.cleared * 200 + state.motes) * 10) / 10,
    cleared: state.cleared,
    kills: state.stats.kills,
    leaks: state.stats.leaks,
    fails: state.stats.fails,
    motes: Math.round(state.motes),
    mode: state.mode,
    sockets: state.sockets.map((sock, i) => sock.tower
      ? `${i === 0 ? 'A' : 'B'}:${sock.tower.type}·L${sock.tower.level}` : `${i === 0 ? 'A' : 'B'}:—`).join(' '),
    core: state.active ? `${Math.max(0, Math.ceil(state.active.baseHp))}/${state.active.baseMax}` : 'safe',
  }),
  stateKey: (state) => {
    const motesBucket = Math.min(6, Math.floor(Math.log2(state.motes + 1)))
    const a = state.active
    const hp = a ? Math.min(2, Math.floor((Math.max(0, a.baseHp) / a.baseMax) * 3)) : 0
    const enemies = a ? Math.min(2, Math.floor(a.enemies.length / 6)) : 0
    const sockets = state.sockets.map((sock) => {
      if (!sock.tower) return '0'
      const t = sock.tower.type === 'lamp' ? 1 : sock.tower.type === 'beacon' ? 2 : 3
      return `${t}${sock.tower.level}`
    }).join('')
    return `${state.cleared}|${state.mode === 'push' ? 1 : 0}|${motesBucket}|${hp}${enemies}|${sockets}|${Math.min(3, state.stats.fails)}`
  },
  features: (state) => {
    const a = state.active
    const sum = (type) => state.sockets.reduce((acc, sock) => {
      if (sock.tower?.type !== type) return acc
      const d = DEFENSE_TOWER_DMG[type]
      return acc + (d.dmg * Math.pow(d.growth, sock.tower.level - 1)) / d.cd
    }, 0)
    const lamp = sum('lamp'), beacon = sum('beacon'), flare = sum('flare')
    const feat = [
      1,
      Math.min(1, Math.log2(state.motes + 1) / 10),
      Math.min(1, state.cleared / 6),
      state.mode === 'push' ? 1 : 0,
      a ? clamp(a.baseHp / a.baseMax, 0, 1) : 1,
      a ? Math.min(1, a.enemies.length / 18) : 0,
      a ? Math.min(1, a.level / 10) : 0,
      Math.min(1, (state.stats.kills + 1) / 120),
      Math.min(1, state.stats.leaks / 30),
      Math.min(1, state.stats.fails / 5),
      Math.min(1, lamp / 80),
      Math.min(1, beacon / 120),
      Math.min(1, flare / 80),
    ]
    for (const sock of state.sockets) {
      feat.push(sock.tower ? 1 : 0)
      feat.push(sock.tower ? Math.min(1, sock.tower.level / 5) : 0)
      feat.push(sock.tower?.type === 'lamp' ? 1 : 0)
      feat.push(sock.tower?.type === 'beacon' ? 1 : 0)
      feat.push(sock.tower?.type === 'flare' ? 1 : 0)
    }
    feat.push(a?.enemies?.some((e) => e.kind === 'boss') ? 1 : 0)
    return feat
  },
}

// =====================================================================
// Stick Swarm (reverse-defense)
// =====================================================================

const SWARM_UPGRADES = [
  { key: 'swarm', label: 'Runners', base: 15, growth: 2.0 },
  { key: 'escort', label: 'Shield escorts', base: 30, growth: 2.15 },
  { key: 'blades', label: 'Blades', base: 20, growth: 2.05 },
  { key: 'plating', label: 'Plating', base: 25, growth: 2.1 },
  { key: 'pace', label: 'Pace', base: 40, growth: 2.35 },
  { key: 'banner', label: 'War banner', base: 35, growth: 2.1 },
]
const SWARM_UP_KEYS = SWARM_UPGRADES.map((u) => u.key)

export function swarmLevel(state, key) {
  const v = state.upgrades?.[key]
  return Number.isFinite(v) ? v : 0
}
export function swarmCost(state, key) {
  const def = SWARM_UPGRADES.find((u) => u.key === key)
  return Math.ceil(def.base * Math.pow(def.growth, swarmLevel(state, key)))
}
/** Total salvage ever earned = wallet + every upgrade ever bought. */
export function swarmLifetimeSalvage(state) {
  let spent = 0
  for (const u of SWARM_UPGRADES) {
    for (let i = 0; i < swarmLevel(state, u.key); i++) {
      spent += Math.ceil(u.base * Math.pow(u.growth, i))
    }
  }
  return state.currency + spent
}

function buildSwarmActions() {
  const actions = []
  for (const u of SWARM_UPGRADES) {
    actions.push(makeAction(`buy:${u.key}`, `Buy ${u.label}`,
      (s) => s.currency + 1e-9 >= swarmCost(s, u.key),
      (s) => {
        const cost = swarmCost(s, u.key)
        if (s.currency + 1e-9 < cost) return false
        s.currency -= cost
        s.upgrades[u.key] = swarmLevel(s, u.key) + 1
        return true
      }))
  }
  for (const route of ['split', 'short', 'long']) {
    actions.push(makeAction(`route:${route}`, `Route ${route}`,
      (s) => (s.route ?? 'split') !== route,
      (s) => { s.route = route; return true }))
  }
  for (const id of Object.keys(swarm.formations || {})) {
    actions.push(makeAction(`formation:${id}`, `Formation ${swarm.formations[id].label}`,
      (s) => (s.formation ?? 'swarm') !== id,
      (s) => { s.formation = id; return true }))
  }
  actions.push(makeAction('rally', 'Rally', (s) => !s.victory && (s.rallyCd ?? 0) <= 0, (s) => swarmRally(s)))
  actions.push(makeAction('wait', 'Wait', () => true, () => true))
  return actions
}

export const swarmEnv = {
  id: 'swarm',
  title: 'Stick Swarm',
  horizon: 600,
  dt: 1,
  create: () => swarm.create(),
  advance: (state, dt) => swarm.advance(state, dt),
  actions: buildSwarmActions(),
  // Lifetime salvage + clears: buying upgrades must not look like a loss.
  score: (state) => (state.cleared * 200) + swarmLifetimeSalvage(state) + (state.victory ? 500 : 0),
  milestone: (state) => ({ cleared: state.cleared, victory: state.victory }),
  metrics: (state, elapsed) => ({
    score: Math.round(((state.cleared * 200) + swarmLifetimeSalvage(state) + (state.victory ? 500 : 0)) * 10) / 10,
    cleared: state.cleared,
    victory: state.victory ? 'yes' : 'no',
    currency: Math.round(state.currency),
    lifetime: Math.round(swarmLifetimeSalvage(state)),
    units: state.units.length,
    route: state.route,
    formation: state.formation ?? 'swarm',
    upgrades: SWARM_UP_KEYS.map((k) => `${k[0]}${swarmLevel(state, k)}`).join(' '),
    base: state.target ? `${Math.max(0, Math.ceil(state.baseHp))}/${defenseBaseHp(state.target)}` : '—',
  }),
  laneGuards: (state) => swarm.laneGuards(state),
  stateKey: (state) => {
    const cur = Math.min(6, Math.floor(Math.log2(state.currency + 1)))
    const hp = state.target ? Math.min(2, Math.floor((Math.max(0, state.baseHp) / defenseBaseHp(state.target)) * 3)) : 0
    const ups = SWARM_UP_KEYS.map((k) => Math.min(5, swarmLevel(state, k))).join('')
    const units = Math.min(2, Math.floor(state.units.length / 12))
    const form = state.formation === 'phalanx' ? 1 : state.formation === 'vanguard' ? 2 : 0
    return `${state.cleared}|${state.victory ? 1 : 0}|${cur}|${hp}|${units}|${ups}|${state.route ?? 'split'}|${form}|${(state.rallyCd ?? 0) > 0 ? 1 : 0}`
  },
  features: (state) => {
    const feat = [
      1,
      Math.min(1, Math.log2(state.currency + 1) / 12),
      Math.min(1, state.cleared / 6),
      state.victory ? 1 : 0,
      state.target ? clamp(state.baseHp / defenseBaseHp(state.target), 0, 1) : 0,
      Math.min(1, state.units.length / 40),
      Math.min(1, state.spawnCount / 40),
      Math.min(1, (state.rallyT ?? 0) / 6),
      (state.rallyCd ?? 0) > 0 ? 1 : 0,
      Math.min(1, (state.farm ?? 0) / 5),
      state.route === 'split' ? 1 : 0,
      state.route === 'short' ? 1 : 0,
      state.route === 'long' ? 1 : 0,
    ]
    for (const k of SWARM_UP_KEYS) feat.push(Math.min(1, swarmLevel(state, k) / 8))
    feat.push(state.units.filter((u) => u.kind === 'shield').length ? 1 : 0)
    feat.push(state.units.filter((u) => u.kind === 'captain').length ? 1 : 0)
    feat.push(state.formation === 'phalanx' ? 1 : 0)
    feat.push(state.formation === 'vanguard' ? 1 : 0)
    return feat
  },
}

function defenseBaseHp(target) {
  const HPS = [550, 1900, 6000, 16000, 40000]
  return HPS[Math.max(0, Math.min(4, target - 1))]
}

export const ENVS = { factory: factoryEnv, defense: defenseEnv, swarm: swarmEnv }
export const SWARM_UPGRADE_KEYS = SWARM_UP_KEYS
