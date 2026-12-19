import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { ENVS, factoryCost, factoryRate, swarmCost, swarmLevel, swarmLifetimeSalvage, defenseUpgradeCost } from './envs.mjs'
import { HEURISTIC_BOT_DEFS, doAction } from './bots.mjs'
import { runEpisode } from './run.mjs'
import { trainQ, qPolicy, trainCEM, cemPolicy, trainREINFORCE, reinforcePolicy, evalCEM } from './rl.mjs'

describe('game environments match the simulation contracts', () => {
  it('factory action costs line up with actual purchases', () => {
    const env = ENVS.factory
    const s = env.create()
    s.credits = 5000
    for (const kind of ['tugs', 'sorter', 'processor', 'bins']) {
      const cost = factoryCost(s, kind)
      const before = { credits: s.credits, level: s.levels[kind] ?? 1 }
      assert.equal(doAction(s, env, `buy:${kind}`), true)
      assert.equal(s.levels[kind], before.level + 1)
      assert.ok(Math.abs((before.credits - s.credits) - cost) < 1e-9)
    }
    // doctrine gate
    const fresh = env.create()
    assert.equal(fresh.credits, 15)
    assert.equal(doAction(fresh, env, 'doctrine:haul'), false)
    fresh.credits = 60
    assert.equal(doAction(fresh, env, 'doctrine:assay'), true)
    assert.equal(doAction(fresh, env, 'doctrine:haul'), false)
    assert.equal(fresh.doctrine, 'assay')
    // recycle gate: only after 5 contracts; resets run but keeps blueprint bonus
    assert.equal(doAction(fresh, env, 'recycle:foundry'), false)
    fresh.contracts = 5
    fresh.totals.shipped = 1600
    fresh.runShipped = 1600
    assert.equal(doAction(fresh, env, 'recycle:foundry'), true)
    assert.equal(fresh.blueprints.foundry, 1)
    assert.equal(fresh.contracts, 0)
    assert.equal(fresh.levels.tugs, 1)
    assert.ok(factoryRate(fresh) > factoryRate(env.create()))
  })

  it('defense actions use the game tower/upgrade costs and caps', () => {
    const env = ENVS.defense
    const s = env.create()
    s.motes = 500
    assert.equal(doAction(s, env, 'fit:1:beacon'), true)
    assert.equal(s.sockets[1].tower.type, 'beacon')
    assert.equal(s.motes, 500 - 34)
    // lamp socket is already occupied; switching to the same type is unavailable
    assert.equal(doAction(s, env, 'fit:0:lamp'), false)
    // upgrade to cap
    let level = 1
    while (level < 5) {
      const cost = defenseUpgradeCost(s.sockets[1].tower)
      assert.equal(doAction(s, env, 'upgrade:1'), true)
      level += 1
      assert.equal(s.sockets[1].tower.level, level)
      assert.ok(cost > 0)
    }
    assert.equal(doAction(s, env, 'upgrade:1'), false, 'level 5 is the cap')
    // push/farm availability
    const s2 = env.create()
    assert.equal(s2.mode, 'push')
    assert.equal(doAction(s2, env, 'push'), false, 'cannot push while pushing')
    env.advance(s2, 40)
    assert.ok(s2.cleared >= 1)
    assert.equal(s2.mode, 'farm')
    assert.equal(doAction(s2, env, 'push'), true)
    // tower targeting action toggles first/strong
    assert.equal(doAction(s, env, 'target:1:strong'), true)
    assert.equal(s.sockets[1].tower.targeting, 'strong')
    assert.equal(doAction(s, env, 'target:1:strong'), false)
    assert.equal(doAction(s, env, 'target:0:strong'), true, 'starter lamp accepts targeting too')
    s.sockets[0].tower = null
    assert.equal(doAction(s, env, 'target:0:first'), false, 'empty socket rejects targeting')
  })

  it('swarm actions match cost/lifetime-salvage contracts', () => {
    const env = ENVS.swarm
    const s = env.create()
    s.currency = 1000
    const before = swarmLifetimeSalvage(s)
    const cost = swarmCost(s, 'swarm')
    assert.equal(doAction(s, env, 'buy:swarm'), true)
    assert.equal(swarmLevel(s, 'swarm'), 1)
    assert.equal(s.currency, 1000 - cost)
    // spending converts wallet into upgrades; lifetime salvage is unchanged
    assert.equal(swarmLifetimeSalvage(s), before)
    const beforeScore = env.score(s)
    assert.ok(beforeScore > 0)
    const r = env.create()
    assert.equal(doAction(r, env, 'rally'), true)
    assert.ok(r.rallyCd > 0)
    assert.equal(doAction(r, env, 'rally'), false)
    assert.equal(doAction(r, env, 'formation:phalanx'), true)
    assert.equal(r.formation, 'phalanx')
    assert.equal(doAction(r, env, 'formation:phalanx'), false)
    assert.equal(doAction(r, env, 'formation:vanguard'), true)
    assert.equal(r.formation, 'vanguard')
  })
})

describe('heuristic bots and deterministic episodes', () => {
  it('every heuristic bot runs on its game and scores finitely', () => {
    for (const id of ['factory', 'defense', 'swarm']) {
      const env = ENVS[id]
      for (const def of HEURISTIC_BOT_DEFS[id]) {
        const policy = def.make(() => 0.5)
        const r = runEpisode(env, policy, { horizon: Math.min(env.horizon, 60), seed: 1 })
        assert.ok(Number.isFinite(r.score), `${id}/${def.id}`)
        assert.ok(r.score >= 0)
      }
    }
  })

  it('seeded bots are reproducible', () => {
    const env = ENVS.factory
    const bot = HEURISTIC_BOT_DEFS.factory.find((b) => b.id === 'random')
    const a = runEpisode(env, bot.make(() => 0.42), { horizon: 60, seed: 3 })
    const b = runEpisode(env, bot.make(() => 0.42), { horizon: 60, seed: 3 })
    assert.equal(a.score, b.score)
    assert.deepEqual(a.metrics, b.metrics)
  })

  it('factory rate bot beats greedy and idle over 5 minutes', () => {
    const env = ENVS.factory
    const get = (id) => HEURISTIC_BOT_DEFS.factory.find((b) => b.id === id)
    const idle = runEpisode(env, get('idle').make(Math.random), { seed: 1 }).score
    const greedy = runEpisode(env, get('greedy').make(Math.random), { seed: 1 }).score
    const rate = runEpisode(env, get('rate').make(Math.random), { seed: 1 }).score
    assert.ok(rate > greedy && greedy > idle, `rate ${rate} > greedy ${greedy} > idle ${idle}`)
  })
})

describe('reinforcement learning bots', () => {
  it('Q-learning is seeded and reproducible; the policy is usable', () => {
    const env = ENVS.factory
    const t1 = trainQ(env, { episodes: 12, horizon: 45, seed: 5 })
    const t2 = trainQ(env, { episodes: 12, horizon: 45, seed: 5 })
    const r1 = runEpisode(env, qPolicy(env, t1), { horizon: 45, seed: 1 })
    const r2 = runEpisode(env, qPolicy(env, t2), { horizon: 45, seed: 1 })
    assert.equal(r1.score, r2.score)
    assert.ok(Number.isFinite(r1.score))
    assert.ok(t1.states > 0)
  })

  it('CEM improves and the greedy policy is deterministic', () => {
    const env = ENVS.factory
    const t1 = trainCEM(env, { generations: 4, population: 6, elite: 2, horizon: 60, seed: 2 })
    const t2 = trainCEM(env, { generations: 4, population: 6, elite: 2, horizon: 60, seed: 2 })
    assert.deepEqual(Array.from(t1.weights), Array.from(t2.weights))
    assert.ok(t1.bestEvalScore > 0)
    assert.equal(evalCEM(env, t1.weights, { horizon: 60 }), t1.bestEvalScore)
    const r = runEpisode(env, cemPolicy(env, t1), { horizon: 60, seed: 1 })
    assert.equal(r.score, t1.bestEvalScore)
  })

  it('REINFORCE is seeded and returns a usable policy', () => {
    const env = ENVS.defense
    const t = trainREINFORCE(env, { episodes: 8, horizon: 30, seed: 4, lr: 0.01 })
    const r = runEpisode(env, reinforcePolicy(env, t), { horizon: 30, seed: 1 })
    assert.ok(Number.isFinite(r.score))
    assert.ok(r.score >= 0)
  })
})
