// Shared episode runner for bots and RL agents.
// Deterministic: env.create/advance are pure simulations, rng is seeded.

import { seededRng } from './envs.mjs'

export function runEpisode(env, policy, { horizon = env.horizon, dt = env.dt, seed = 1, trace } = {}) {
  const state = env.create()
  const rng = seededRng(seed)
  const initialScore = env.score(state)
  let firstScoreAt = null
  let victoryAt = null
  const samples = []
  const sampleEvery = Math.max(1, Math.floor(horizon / 8))
  let steps = 0
  for (let t = 0; t < horizon; t += dt) {
    steps += 1
    policy.act(state, env, { t, dt, rng })
    env.advance(state, dt)
    const score = env.score(state)
    if (firstScoreAt === null && score > initialScore + 1e-9) firstScoreAt = t + dt
    if (env.id === 'swarm' && state.victory && victoryAt === null) victoryAt = t + dt
    if (trace && steps % sampleEvery === 0) samples.push({ t: t + dt, score: Math.round(score * 100) / 100 })
  }
  return {
    state,
    score: env.score(state),
    metrics: env.metrics(state, horizon),
    horizon,
    steps,
    firstScoreAt,
    victoryAt,
    samples,
  }
}
