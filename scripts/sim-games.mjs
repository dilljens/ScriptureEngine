#!/usr/bin/env node
// Headless balance simulator + bot arena for the three Idle Lab games.
//
//   node scripts/sim-games.mjs                        # all games, all bots
//   node scripts/sim-games.mjs --games=defense
//   node scripts/sim-games.mjs --bots=idle,greedy,rl-q
//   node scripts/sim-games.mjs --minutes=10 --episodes=5 --json
//   node scripts/sim-games.mjs --list
//   node scripts/sim-games.mjs --no-rl                 # heuristic bots only
//
// Bot families:
//   baselines   idle, random
//   heuristics  greedy, spender, rate, balanced, turtle, smart, human,
//               one-trick, planner (rollout lookahead), ...
//   RL          rl-q    tabular Q-learning (epsilon-greedy, seeded)
//               rl-cem  cross-entropy policy search over linear softmax
//
// Reports are advisory (not pass/fail tests): use them to compare strategies
// and spot walls/degenerate strategies. Deterministic bots use one episode;
// stochastic bots (random/human/rl training randomness) average --episodes
// seeds and report min..max.

import { ENVS } from './games/envs.mjs'
import { HEURISTIC_BOT_DEFS } from './games/bots.mjs'
import { runEpisode } from './games/run.mjs'
import { trainQ, qPolicy, trainCEM, cemPolicy, trainREINFORCE, reinforcePolicy } from './games/rl.mjs'

const GAME_ORDER = ['factory', 'defense', 'swarm']

function parseArgs(argv) {
  const opts = {
    games: [...GAME_ORDER],
    bots: 'all',
    minutes: null,
    episodes: 3,
    seed: 1,
    json: false,
    list: false,
    noRl: false,
    trace: false,
    rlQEpisodes: 180,
    rlCemGenerations: 18,
    rlCemPopulation: 16,
    rlReinforceEpisodes: null,
  }
  for (const arg of argv) {
    if (arg === '--json') opts.json = true
    else if (arg === '--list') opts.list = true
    else if (arg === '--no-rl') opts.noRl = true
    else if (arg === '--trace') opts.trace = true
    else if (arg.startsWith('--games=')) opts.games = arg.slice(8).split(',').filter((g) => ENVS[g])
    else if (arg.startsWith('--bots=')) opts.bots = arg.slice(7)
    else if (arg.startsWith('--minutes=')) opts.minutes = Number(arg.slice(10))
    else if (arg.startsWith('--episodes=')) opts.episodes = Math.max(1, Number(arg.slice(11)) || 1)
    else if (arg.startsWith('--seed=')) opts.seed = Number(arg.slice(7)) || 1
    else if (arg.startsWith('--rl-q-episodes=')) opts.rlQEpisodes = Math.max(1, Number(arg.slice(16)) || 1)
    else if (arg.startsWith('--rl-cem-gens=')) opts.rlCemGenerations = Math.max(1, Number(arg.slice(14)) || 1)
    else if (arg.startsWith('--rl-cem-pop=')) opts.rlCemPopulation = Math.max(2, Number(arg.slice(13)) || 2)
    else if (arg.startsWith('--rl-reinforce-episodes=')) opts.rlReinforceEpisodes = Math.max(1, Number(arg.slice(24)) || 1)
  }
  return opts
}

function botFilter(spec, ids) {
  if (spec === 'all') return true
  if (spec === 'heuristics') return !ids.startsWith('rl-')
  if (spec === 'rl') return ids.startsWith('rl-')
  return spec.split(',').includes(ids)
}

function averageMetrics(runs) {
  if (runs.length === 1) return runs[0].metrics
  const out = { ...runs[0].metrics }
  for (const [key, value] of Object.entries(out)) {
    if (typeof value === 'number') {
      const vals = runs.map((r) => r.metrics[key]).filter((v) => typeof v === 'number')
      out[key] = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10
    }
  }
  return out
}

function buildBotDefs(envId, env, horizon, opts, rlCache) {
  const defs = HEURISTIC_BOT_DEFS[envId].filter((def) => botFilter(opts.bots, def.id))
  const want = (id) => botFilter(opts.bots, id)
  if (!opts.noRl && want('rl-q')) {
    if (!rlCache.q) {
      if (opts.trace) console.error(`[${envId}] training tabular Q-learning…`)
      const trained = trainQ(env, { episodes: opts.rlQEpisodes, horizon, trace: opts.trace })
      rlCache.q = { trained, policy: qPolicy(env, trained) }
    }
    const { trained, policy } = rlCache.q
    defs.push({
      id: 'rl-q',
      label: 'RL · Tabular Q-learning',
      description: `Epsilon-greedy Q-learning over discretized state (${trained.states} states, ${trained.trainEpisodes} episodes).`,
      rl: true,
      make: () => policy,
      note: `states=${trained.states}`,
    })
  }
  if (!opts.noRl && want('rl-reinforce')) {
    if (!rlCache.reinforce) {
      if (opts.trace) console.error(`[${envId}] training REINFORCE policy gradient…`)
      // Per-game defaults: defense needs a smaller LR + longer rollouts.
      const episodes = opts.rlReinforceEpisodes ?? (envId === 'defense' ? 400 : 180)
      const lr = envId === 'defense' ? 0.01 : 0.03
      const trained = trainREINFORCE(env, { episodes, lr, horizon, trace: opts.trace })
      rlCache.reinforce = { trained, policy: reinforcePolicy(env, trained) }
    }
    const { trained, policy } = rlCache.reinforce
    defs.push({
      id: 'rl-reinforce',
      label: 'RL · REINFORCE policy gradient',
      description: `Linear softmax policy gradient with mean baseline (${trained.episodes} episodes).`,
      rl: true,
      make: () => policy,
      note: `lastReturn=${trained.avgReturn.toFixed(2)}`,
    })
  }
  if (!opts.noRl && want('rl-cem')) {
    if (!rlCache.cem) {
      if (opts.trace) console.error(`[${envId}] training CEM policy search…`)
      const trained = trainCEM(env, {
        generations: opts.rlCemGenerations,
        population: opts.rlCemPopulation,
        horizon,
        trace: opts.trace,
      })
      rlCache.cem = { trained, policy: cemPolicy(env, trained) }
    }
    const { trained, policy } = rlCache.cem
    defs.push({
      id: 'rl-cem',
      label: 'RL · CEM policy search',
      description: `Cross-entropy policy search over ${trained.nA}×${trained.nF} linear softmax weights.`,
      rl: true,
      make: () => policy,
      note: `bestEval=${trained.bestEvalScore.toFixed(1)} gen=${trained.bestGeneration}`,
    })
  }
  return defs
}

export function simulate(options = {}) {
  const opts = { ...parseArgs([]), ...options }
  const result = { games: {}, options: { episodes: opts.episodes, seed: opts.seed, minutes: opts.minutes } }
  for (const envId of opts.games) {
    const env = ENVS[envId]
    if (!env) continue
    const horizon = opts.minutes ? opts.minutes * 60 : env.horizon
    const rlCache = {}
    const defs = buildBotDefs(envId, env, horizon, opts, rlCache)
    const bots = []
    for (const def of defs) {
      const runs = []
      const episodes = def.stochastic ? opts.episodes : 1
      for (let i = 0; i < episodes; i++) {
        const rng = (() => {
          let s = (opts.seed + i * 7919 + def.id.length * 131) >>> 0
          return () => {
            s = (s + 0x6D2B79F5) | 0
            let t = Math.imul(s ^ (s >>> 15), 1 | s)
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296
          }
        })()
        const policy = def.make(rng)
        runs.push(runEpisode(env, policy, { horizon, seed: opts.seed + i }))
      }
      const scores = runs.map((r) => r.score)
      const mean = scores.reduce((a, b) => a + b, 0) / scores.length
      bots.push({
        id: def.id,
        label: def.label,
        description: def.description,
        stochastic: Boolean(def.stochastic),
        rl: Boolean(def.rl),
        note: def.note || '',
        episodes,
        score: {
          mean: Math.round(mean * 10) / 10,
          min: Math.round(Math.min(...scores) * 10) / 10,
          max: Math.round(Math.max(...scores) * 10) / 10,
        },
        metrics: averageMetrics(runs),
        samples: runs[0].samples,
      })
    }
    bots.sort((a, b) => b.score.mean - a.score.mean)
    result.games[envId] = { title: env.title, horizon, bots }
  }
  return result
}

const COLUMNS = {
  factory: ['score.mean', 'metrics.contracts', 'metrics.shipped', 'metrics.levels', 'metrics.doctrine', 'metrics.earnedPerMin'],
  defense: ['score.mean', 'metrics.cleared', 'metrics.kills', 'metrics.leaks', 'metrics.fails', 'metrics.sockets'],
  swarm: ['score.mean', 'metrics.cleared', 'metrics.victory', 'metrics.currency', 'metrics.upgrades'],
}

function cell(value) {
  return String(value ?? '—').replace(/\s+/g, ' ')
}

export function formatReport(data) {
  const lines = []
  for (const [id, game] of Object.entries(data.games)) {
    lines.push('')
    lines.push(`=== ${game.title} (${id}) · ${Math.round(game.horizon / 60)} min horizon · sorted by score ===`)
    const cols = COLUMNS[id] || ['score.mean']
    const rows = game.bots.map((b) => {
      const row = [b.id, b.score.min !== b.score.max ? `${b.score.mean} (${b.score.min}–${b.score.max})` : String(b.score.mean)]
      for (const col of cols.slice(1)) {
        const [a, b2] = col.split('.')
        row.push(cell(b[a]?.[b2] ?? b[a]))
      }
      return row
    })
    const headers = ['bot', 'score', ...cols.slice(1).map((c) => c.split('.')[1])]
    const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
    const fmt = (row) => row.map((c, i) => c.padEnd(widths[i])).join('  ')
    lines.push(fmt(headers))
    lines.push(widths.map((w) => '-'.repeat(w)).join('  '))
    for (const row of rows) lines.push(fmt(row))
    for (const b of game.bots) {
      if (b.note) lines.push(`  ${b.id}: ${b.note}`)
    }
  }
  lines.push('')
  lines.push('Scores are advisory balance signals (not pass/fail). Stochastic bots average --episodes seeds;')
  lines.push('idle is the passive floor; bots are optimists — a real learner is slower than every bot here.')
  return lines.join('\n')
}

function printList() {
  for (const game of GAME_ORDER) {
    console.log(`\n${game}:`)
    for (const def of HEURISTIC_BOT_DEFS[game]) {
      console.log(`  ${def.id.padEnd(10)} ${def.label}${def.stochastic ? ' [stochastic]' : ''}`)
      console.log(`             ${def.description}`)
    }
    console.log('  rl-q           RL · Tabular Q-learning')
    console.log('  rl-reinforce   RL · REINFORCE policy gradient')
    console.log('  rl-cem         RL · CEM policy search')
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.list) { printList(); return }
  const data = simulate(opts)
  if (opts.json) console.log(JSON.stringify(data, null, 2))
  else console.log(formatReport(data))
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('sim-games.mjs')) {
  main()
}
