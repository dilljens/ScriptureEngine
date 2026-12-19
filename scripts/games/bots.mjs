// Heuristic bot policies for the three Idle Lab environments.
// Each definition's make(rng) returns a tiny policy with act(state, env, ctx).
// Bots are deterministic given their seeded rng; nothing here touches saves.

import {
  clone,
  factoryCost,
  factoryRate,
  swarmCost,
  swarmLevel,
  defenseUpgradeCost,
  SWARM_UPGRADE_KEYS,
} from './envs.mjs'

const TOWER_COST = { lamp: 22, beacon: 34, flare: 28 }
const FACTORY_KINDS = ['tugs', 'sorter', 'processor', 'bins']

export function doAction(state, env, id) {
  const action = env.actions.find((a) => a.id === id)
  if (!action || !action.can(state)) return false
  return Boolean(action.apply(state))
}

function randomPick(list, rng) {
  return list[Math.floor(rng() * list.length)]
}

// ---------- costs used by ranking (mirror the pure game contract) ----------

function defenseActionCost(state, id) {
  if (id.startsWith('fit:')) return TOWER_COST[id.split(':')[2]] ?? 0
  if (id.startsWith('upgrade:')) {
    const i = Number(id.split(':')[1])
    return defenseUpgradeCost(state.sockets[i].tower)
  }
  return 0
}

// =====================================================================
// Factory bots
// =====================================================================

function factoryAvailableBuys(state) {
  return FACTORY_KINDS.filter((kind) => state.credits + 1e-9 >= factoryCost(state, kind))
    .map((kind) => ({ kind, cost: factoryCost(state, kind) }))
}

/** Pick best upgrade by estimated steady-state credits/s gained per credit. */
function factoryRateChoice(state, { binBonus = 0 } = {}) {
  // Endless-blueprint: after 5 contracts, compare next-run rates with each
  // blueprint and choose the larger one.
  if ((state.contracts ?? 0) >= 5) {
    const f = factoryRate({ ...state, blueprints: { ...(state.blueprints || {}), foundry: (state.blueprints?.foundry ?? 0) + 1 } })
    const l = factoryRate({ ...state, blueprints: { ...(state.blueprints || {}), logistics: (state.blueprints?.logistics ?? 0) + 1 } })
    return l > f ? 'recycle:logistics' : 'recycle:foundry'
  }
  if (!state.doctrine && state.credits + 1e-9 >= 60) {
    const haul = factoryRate(state, 'haul')
    const assay = factoryRate(state, 'assay')
    return assay >= haul ? 'doctrine:assay' : 'doctrine:haul'
  }
  const rate = factoryRate(state)
  const capRaw = 10 + 2 * (state.levels?.tugs ?? 1) + 4 * ((state.levels?.bins ?? 1) - 1)
  const capSorted = 8 + 1.5 * (state.levels?.sorter ?? 1) + 4 * ((state.levels?.bins ?? 1) - 1)
  const pressure = Math.max(state.raw / Math.max(1, capRaw), state.sorted / Math.max(1, capSorted))
  let best = null
  for (const kind of FACTORY_KINDS) {
    const cost = factoryCost(state, kind)
    if (state.credits + 1e-9 < cost) continue
    const probe = { ...state, levels: { ...state.levels, [kind]: (state.levels[kind] ?? 1) + 1 } }
    let gain = factoryRate(probe) - rate
    if (kind === 'bins' && binBonus > 0 && pressure > 0.5) gain += rate * binBonus * (pressure - 0.5)
    if (gain <= 1e-9) continue
    const value = gain / cost
    if (!best || value > best.value) best = { id: `buy:${kind}`, value }
  }
  return best?.id ?? null
}

function factorySmartStep(state, env, opts = {}) {
  const pick = factoryRateChoice(state, opts)
  if (pick) return doAction(state, env, pick)
  return false
}

export const FACTORY_BOT_DEFS = [
  {
    id: 'idle',
    label: 'Idle',
    description: 'Never acts — passive baseline.',
    make: () => ({ act() {} }),
  },
  {
    id: 'random',
    label: 'Random',
    description: 'Uniform random legal action every tick.',
    stochastic: true,
    make: (rng) => ({
      act(state, env) {
        const available = env.actions.filter((a) => a.can(state))
        const pick = randomPick(available, rng)
        if (pick) pick.apply(state)
      },
    }),
  },
  {
    id: 'onetrick',
    label: 'One-trick (tugs only)',
    description: 'Only buys Tug fleet; chooses Haul at 60. Shows a degenerate strategy.',
    make: () => ({
      act(state, env) {
        if (!state.doctrine && state.credits + 1e-9 >= 60) { doAction(state, env, 'doctrine:haul'); return }
        doAction(state, env, 'buy:tugs')
      },
    }),
  },
  {
    id: 'greedy',
    label: 'Greedy (cheapest, Haul)',
    description: 'Chooses Haul at 60 credits, then buys the cheapest affordable upgrade.',
    make: () => ({
      act(state, env) {
        if (!state.doctrine && state.credits + 1e-9 >= 60) { doAction(state, env, 'doctrine:haul'); return }
        const buys = factoryAvailableBuys(state).sort((a, b) => a.cost - b.cost)
        if (buys.length) doAction(state, env, `buy:${buys[0].kind}`)
      },
    }),
  },
  {
    id: 'spender',
    label: 'Big spender (priciest, Assay)',
    description: 'Saves for Assay at 60 credits, then buys the most expensive affordable upgrade.',
    make: () => ({
      act(state, env) {
        if (!state.doctrine) {
          if (state.credits + 1e-9 >= 60) doAction(state, env, 'doctrine:assay')
          return
        }
        const buys = factoryAvailableBuys(state).sort((a, b) => b.cost - a.cost)
        if (buys.length) doAction(state, env, `buy:${buys[0].kind}`)
      },
    }),
  },
  {
    id: 'rate',
    label: 'Rate engine (Δcredits/s per credit)',
    description: 'Buys the upgrade with the best marginal steady-state rate per credit; picks the better doctrine.',
    make: () => ({ act: (state, env) => factorySmartStep(state, env, {}) }),
  },
  {
    id: 'balanced',
    label: 'Buffer-aware (rate + cargo pressure)',
    description: 'Rate engine that adds a pressure bonus toward Cargo bays when buffers are >50% full.',
    make: () => ({ act: (state, env) => factorySmartStep(state, env, { binBonus: 0.3 }) }),
  },
  {
    id: 'human',
    label: 'Human-ish',
    description: 'Acts every 2–4.5 s and picks a random legal action 25% of the time.',
    stochastic: true,
    make: (rng) => {
      let nextAt = 0.5
      return {
        act(state, env, ctx = {}) {
          if ((ctx.t ?? 0) < nextAt) return
          nextAt = (ctx.t ?? 0) + 2 + rng() * 2.5
          if (rng() < 0.25) {
            const available = env.actions.filter((a) => a.can(state))
            const pick = randomPick(available, rng)
            if (pick) pick.apply(state)
            return
          }
          factorySmartStep(state, env, { binBonus: 0.3 })
        },
      }
    },
  },
  {
    id: 'planner',
    label: 'Rollout planner (10 s lookahead)',
    description: 'Clones the sim, applies each affordable action + 10 s, and takes the best earnings delta.',
    make: () => ({
      act(state, env) {
        const baseline = clone(state)
        env.advance(baseline, 10)
        const baseScore = env.score(baseline)
        let bestId = null
        let bestGain = 1e-4
        for (const action of env.actions) {
          if (action.id === 'wait' || !action.can(state)) continue
          const probe = clone(state)
          action.apply(probe)
          env.advance(probe, 10)
          const gain = env.score(probe) - baseScore
          if (gain > bestGain) { bestGain = gain; bestId = action.id }
        }
        if (bestId) doAction(state, env, bestId)
      },
    }),
  },
]

// =====================================================================
// Defense bots
// =====================================================================

function defenseBuyList(state, env) {
  return env.actions
    .filter((a) => (a.id.startsWith('fit:') || a.id.startsWith('upgrade:')) && a.can(state))
    .map((action) => ({ action, cost: defenseActionCost(state, action.id) }))
}

function noSwitchBuys(state, env) {
  return defenseBuyList(state, env).filter(({ action }) => {
    if (!action.id.startsWith('fit:')) return true
    const i = Number(action.id.split(':')[1])
    return !state.sockets[i]?.tower
  })
}

const bothTowersBuilt = (state) => state.sockets.every((s) => s.tower)
const towerDps = (tw) => {
  if (!tw) return 0
  const def = tw.type === 'lamp' ? { dmg: 7, cd: 0.45, growth: 1.5 }
    : tw.type === 'beacon' ? { dmg: 30, cd: 1.7, growth: 1.6 }
      : { dmg: 9, cd: 1.05, growth: 1.45 }
  return (def.dmg * Math.pow(def.growth, tw.level - 1)) / def.cd
}

function defenseSmartStep(state, env, rng, noise = 0) {
  if (state.mode === 'push' && state.active) return false
  const buys = noSwitchBuys(state, env)
  // Build socket B as a Beacon first (bosses shrug off Lamp damage), then use dps/cost.
  if (!state.sockets[1].tower) {
    const beacon = buys.find((b) => b.action.id === 'fit:1:beacon')
    if (beacon && (state.cleared >= 1 || noise === 0)) {
      if (rng() >= noise || state.motes >= 34) return beacon.action.apply(state)
    }
  }
  if (buys.length) {
    if (noise && rng() < noise) {
      const random = randomPick(buys, rng)
      return random.action.apply(state)
    }
    // marginal dps per mote: building/upgrading a tower changes its dps
    let best = null
    for (const { action, cost } of buys) {
      let gain = 0
      if (action.id.startsWith('upgrade:')) {
        const i = Number(action.id.split(':')[1])
        const tw = state.sockets[i].tower
        const before = towerDps(tw)
        const after = towerDps({ ...tw, level: tw.level + 1 })
        gain = after - before
      } else {
        const [, i, type] = action.id.split(':')
        if (state.sockets[Number(i)].tower) continue
        gain = towerDps({ type, level: 1 })
        // boss mitigation makes Beacon worth ~2x its sheet dps for later waves
        if (type === 'beacon' && state.cleared >= 2) gain *= 1.8
        if (type === 'flare') gain *= 1.25 // splash value
      }
      const value = gain / Math.max(1, cost)
      if (!best || value > best.value) best = { action, value }
    }
    if (best) return best.action.apply(state)
  }
  if (bothTowersBuilt(state)) return doAction(state, env, 'push')
  return false
}

function defenseGreedyStep(state, env) {
  if (state.mode === 'push' && state.active) return false
  const buys = noSwitchBuys(state, env).sort((a, b) => a.cost - b.cost)
  if (buys.length) return buys[0].action.apply(state)
  if (bothTowersBuilt(state)) return doAction(state, env, 'push')
  return false
}

export const DEFENSE_BOT_DEFS = [
  {
    id: 'idle',
    label: 'Idle',
    description: 'Never acts. Starter Lamp clears wave 1 then farms it forever.',
    make: () => ({ act() {} }),
  },
  {
    id: 'random',
    label: 'Random',
    description: 'Uniform random legal action every tick.',
    stochastic: true,
    make: (rng) => ({
      act(state, env) {
        const available = env.actions.filter((a) => a.can(state))
        const pick = randomPick(available, rng)
        if (pick) pick.apply(state)
      },
    }),
  },
  {
    id: 'rusher',
    label: 'Rusher (push ASAP)',
    description: 'Pushes whenever not already pushing; never builds or upgrades.',
    make: () => ({
      act(state, env) {
        if (state.mode !== 'push') doAction(state, env, 'push')
      },
    }),
  },
  {
    id: 'greedy',
    label: 'Greedy (cheapest, push when broke)',
    description: 'Buys the cheapest tower/upgrade, pushes when both sockets are filled and nothing is affordable.',
    make: () => ({ act: (state, env) => defenseGreedyStep(state, env) }),
  },
  {
    id: 'turtle',
    label: 'Turtle (over-build, then push)',
    description: 'Farms until both towers reach the wave threshold; one extra level after each failed push.',
    make: () => {
      let lastFails = 0
      let extra = 0
      return {
        act(state, env) {
          if (state.stats.fails > lastFails) {
            lastFails = state.stats.fails
            extra = Math.min(2, extra + 1)
          }
          if (state.mode === 'push' && state.active) return false
          if (state.stats.fails === lastFails && state.cleared > 0) {
            // a successful clear resets the over-build buffer
            if (state.cleared >= 1 && extra > 0 && state.mode !== 'push') extra = 0
          }
          const target = Math.min(5, state.cleared + 1 + extra)
          if (!state.sockets[1].tower) {
            if (doAction(state, env, 'fit:1:beacon')) return true
            return false // save for Beacon
          }
          const upgrades = noSwitchBuys(state, env)
            .filter(({ action }) => action.id.startsWith('upgrade:'))
            .filter(({ action }) => {
              const i = Number(action.id.split(':')[1])
              return state.sockets[i].tower.level < target
            })
            .sort((a, b) => a.cost - b.cost)
          if (upgrades.length) return upgrades[0].action.apply(state)
          const levels = state.sockets.map((s) => s.tower?.level ?? 0)
          if (Math.min(...levels) >= target) return doAction(state, env, 'push')
          return false
        },
      }
    },
  },
  {
    id: 'smart',
    label: 'Smart (Lamp+Beacon, Δdps/mote)',
    description: 'Builds a Beacon in socket B, then buys the best marginal dps per mote; pushes when broke.',
    make: (rng) => ({ act: (state, env) => defenseSmartStep(state, env, rng, 0) }),
  },
  {
    id: 'human',
    label: 'Human-ish',
    description: 'Acts every 2–4 s, 25% noisy choices, otherwise smart.',
    stochastic: true,
    make: (rng) => {
      let nextAt = 0.3
      return {
        act(state, env, ctx = {}) {
          if ((ctx.t ?? 0) < nextAt) return
          nextAt = (ctx.t ?? 0) + 2 + rng() * 2
          defenseSmartStep(state, env, rng, 0.25)
        },
      }
    },
  },
]

// =====================================================================
// Swarm bots
// =====================================================================

function swarmAvailableBuys(state, env) {
  return env.actions
    .filter((a) => a.id.startsWith('buy:') && a.can(state))
    .map((action) => ({ action, key: action.id.slice(4), cost: swarmCost(state, action.id.slice(4)) }))
}

function swarmUpgradeScore(state, key, cost) {
  const l = swarmLevel(state, key)
  const rel = (gain) => gain / Math.max(1, cost)
  if (key === 'swarm') {
    const interval = (n) => Math.max(0.5, 1.7 * Math.pow(0.87, n))
    const gain = 1 / interval(l + 1) - 1 / interval(l)
    return rel(gain * 2.2)
  }
  if (key === 'blades') {
    const base = 1.2 + l * 0.5
    return rel((0.5 / base) * 1.4)
  }
  if (key === 'plating') {
    const base = 18 + l * 10
    return rel((10 / base) * 0.75)
  }
  if (key === 'escort') {
    const every = Math.max(2, 5 - l)
    const next = Math.max(2, 5 - (l + 1))
    const gain = (1 / next - 1 / every) + 0.35 / next
    return rel(gain * 1.6)
  }
  if (key === 'pace') return rel(0.08 * 0.35)
  if (key === 'banner') return rel(l === 0 ? 0.28 : 0.12)
  return rel(0)
}

function swarmSmartStep(state, env, rng, noise = 0) {
  // Open with Vanguard for a fast base-1 break, then switch to Shieldwall so
  // later forts keep more units alive; both orders beat default Swarm here.
  const wantFormation = (state.cleared ?? 0) < 1 ? 'vanguard' : 'phalanx';
  if ((state.formation ?? 'swarm') !== wantFormation && doAction(state, env, `formation:${wantFormation}`)) {
    if (!noise || rng() >= noise) return true
  }
  // Read the fort's lane guards: light guard (<=1) is the safe route; heavy
  // guard alternates upper/lower each base. Switch before spending this tick.
  if (env.laneGuards) {
    const [upper, lower] = env.laneGuards(state);
    const want = upper <= lower ? 'short' : 'long';
    if ((state.route ?? 'split') !== want && doAction(state, env, `route:${want}`)) {
      if (!noise || rng() >= noise) return true
    }
  }
  if (doAction(state, env, 'rally')) {
    if (!noise || rng() >= noise) return true
  }
  const buys = swarmAvailableBuys(state, env)
  if (!buys.length) return false
  if (noise && rng() < noise) {
    return randomPick(buys, rng).action.apply(state)
  }
  let best = null
  for (const { action, key, cost } of buys) {
    const value = swarmUpgradeScore(state, key, cost)
    if (!best || value > best.value) best = { action, value }
  }
  return best.action.apply(state)
}

function swarmGreedyStep(state, env) {
  if (doAction(state, env, 'rally')) return true
  const buys = swarmAvailableBuys(state, env).sort((a, b) => a.cost - b.cost)
  if (buys.length) return buys[0].action.apply(state)
  return false
}

export const SWARM_BOT_DEFS = [
  {
    id: 'idle',
    label: 'Idle',
    description: 'Never acts — bare auto-spawn baseline.',
    make: () => ({ act() {} }),
  },
  {
    id: 'random',
    label: 'Random',
    description: 'Uniform random legal action every tick.',
    stochastic: true,
    make: (rng) => ({
      act(state, env) {
        const available = env.actions.filter((a) => a.can(state))
        const pick = randomPick(available, rng)
        if (pick) pick.apply(state)
      },
    }),
  },
  {
    id: 'onetrick',
    label: 'One-trick (Blades + Rally)',
    description: 'Only buys Blades; always rallies when ready.',
    make: () => ({
      act(state, env) {
        doAction(state, env, 'rally')
        doAction(state, env, 'buy:blades')
      },
    }),
  },
  {
    id: 'greedy',
    label: 'Greedy (cheapest + Rally)',
    description: 'Buys the cheapest upgrade and rallies on cooldown; split lanes.',
    make: () => ({ act: (state, env) => swarmGreedyStep(state, env) }),
  },
  {
    id: 'value',
    label: 'Value mix (+ Rally)',
    description: 'Rallies on cooldown and buys the upgrade with the best estimated dps-per-salvage.',
    make: (rng) => ({ act: (state, env) => swarmSmartStep(state, env, rng, 0) }),
  },
  {
    id: 'human',
    label: 'Human-ish',
    description: 'Acts every 2–4 s, 25% noisy choices, otherwise value mix.',
    stochastic: true,
    make: (rng) => {
      let nextAt = 0.5
      return {
        act(state, env, ctx = {}) {
          if ((ctx.t ?? 0) < nextAt) return
          nextAt = (ctx.t ?? 0) + 2 + rng() * 2
          swarmSmartStep(state, env, rng, 0.25)
        },
      }
    },
  },
  {
    id: 'planner',
    label: 'Rollout planner (8 s lookahead)',
    description: 'Clones the sim, buys each affordable upgrade + 8 s, and takes the best score delta.',
    make: () => ({
      act(state, env) {
        if (doAction(state, env, 'rally')) return
        const baseline = clone(state)
        env.advance(baseline, 8)
        const baseScore = env.score(baseline)
        let bestId = null
        let bestGain = 1e-3
        for (const { action } of swarmAvailableBuys(state, env)) {
          const probe = clone(state)
          action.apply(probe)
          env.advance(probe, 8)
          const gain = env.score(probe) - baseScore
          if (gain > bestGain) { bestGain = gain; bestId = action.id }
        }
        if (bestId) doAction(state, env, bestId)
      },
    }),
  },
]

export const HEURISTIC_BOT_DEFS = {
  factory: FACTORY_BOT_DEFS,
  defense: DEFENSE_BOT_DEFS,
  swarm: SWARM_BOT_DEFS,
}
