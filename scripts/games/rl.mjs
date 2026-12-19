// Dependency-free reinforcement learning agents for the Idle Lab sims.
//
// Two methods, both deterministic given a seed and both trained offline:
//   1. Tabular Q-learning over discretized state keys (classic RL; easy to
//      inspect, good for small state spaces like the factory).
//   2. Cross-entropy policy search (black-box / evolutionary RL) over a linear
//      softmax policy on normalized features. It generalizes across continuous
//      state (motes/HP/levels) where tabular Q tables blow up.
//
// A DQN/REINFORCE network is intentionally left for a later step: these games
// have cheap deterministic simulators, so planning/CEM/Q-learning cover the
// balance-testing need without a neural-net dependency.

import { seededRng } from './envs.mjs'

function legalIndices(env, state) {
  const out = []
  for (let i = 0; i < env.actions.length; i++) if (env.actions[i].can(state)) out.push(i)
  if (out.length === 0) out.push(env.actions.length - 1) // wait is always last
  return out
}

function argmax(values, indices) {
  let best = indices[0]
  for (const i of indices) if (values[i] > values[best]) best = i
  return best
}

// =====================================================================
// 1. Tabular Q-learning
// =====================================================================

/**
 * Train a tabular Q policy. Reward is the per-step change in env.score
 * (scaled by 1/100), gamma ~0.985, epsilon decays from 1 to 0.05.
 */
export function trainQ(env, {
  episodes = 220,
  horizon = env.horizon,
  dt = env.id === 'factory' ? 1 : 2,
  seed = 7,
  alpha = 0.2,
  gamma = 0.985,
  minEpsilon = 0.05,
  trace = false,
} = {}) {
  const rng = seededRng(seed)
  const actions = env.actions.length
  const q = new Map()
  const row = (key) => {
    let r = q.get(key)
    if (!r) { r = new Float64Array(actions); q.set(key, r) }
    return r
  }
  const scoreScale = 100
  let lastAvg = 0
  for (let ep = 0; ep < episodes; ep++) {
    const epsilon = minEpsilon + (1 - minEpsilon) * Math.exp(-ep / Math.max(1, episodes * 0.22))
    const state = env.create()
    let score = env.score(state)
    let episodeReward = 0
    for (let t = 0; t < horizon; t += dt) {
      const legal = legalIndices(env, state)
      const key = env.stateKey(state)
      const qs = row(key)
      let action
      if (rng() < epsilon) action = legal[Math.floor(rng() * legal.length)]
      else action = argmax(qs, legal)
      env.actions[action].apply(state)
      env.advance(state, dt)
      const nextScore = env.score(state)
      const reward = (nextScore - score) / scoreScale
      episodeReward += reward
      score = nextScore
      let target = 0
      if (t + dt < horizon) {
        const nextLegal = legalIndices(env, state)
        const nextRow = row(env.stateKey(state))
        target = nextRow[argmax(nextRow, nextLegal)]
      }
      qs[action] += alpha * (reward + gamma * target - qs[action])
    }
    lastAvg = episodeReward / Math.max(1, horizon / dt)
    if (trace && (ep + 1) % Math.ceil(episodes / 4) === 0) {
      console.log(`  qlearn ep ${ep + 1}/${episodes} states=${q.size} avgReward=${lastAvg.toFixed(4)}`)
    }
  }
  return { q, states: q.size, trainEpisodes: episodes, trainHorizon: horizon, trainAvgReward: lastAvg, dt }
}

export function qPolicy(env, trained) {
  const { q } = trained
  return {
    meta: { states: q.size },
    act(state, env) {
      const legal = legalIndices(env, state)
      const row = q.get(env.stateKey(state))
      const action = row ? argmax(row, legal) : legal[0]
      env.actions[action].apply(state)
    },
  }
}

// =====================================================================
// 2. Cross-entropy policy search (linear softmax over features)
// =====================================================================

function gaussian(rng) {
  let u = 0
  let v = 0
  while (u === 0) u = rng()
  while (v === 0) v = rng()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

function linearScores(weights, phi, action, nF) {
  const offset = action * nF
  let s = 0
  for (let f = 0; f < nF; f++) s += weights[offset + f] * phi[f]
  return s
}

export function evalCEM(env, weights, { horizon = env.horizon, dt = env.id === 'factory' ? 1 : 2 } = {}) {
  const state = env.create()
  const nF = env.features(state).length
  for (let t = 0; t < horizon; t += dt) {
    const legal = legalIndices(env, state)
    const phi = env.features(state)
    let best = legal[0]
    let bestScore = -Infinity
    for (const a of legal) {
      const s = linearScores(weights, phi, a, nF)
      if (s > bestScore) { bestScore = s; best = a }
    }
    env.actions[best].apply(state)
    env.advance(state, dt)
  }
  return env.score(state)
}

export function trainCEM(env, {
  generations = 22,
  population = 20,
  elite = 5,
  horizon = env.horizon,
  dt = env.id === 'factory' ? 1 : 2,
  seed = 3,
  sigma0 = 0.6,
  trace = false,
} = {}) {
  const rng = seededRng(seed)
  const nF = env.features(env.create()).length
  const nA = env.actions.length
  const dims = nA * nF
  let mean = new Float64Array(dims)
  let sigma = new Float64Array(dims).fill(sigma0)
  let best = { weights: new Float64Array(dims), score: -Infinity, generation: 0 }
  const scores = []
  for (let g = 0; g < generations; g++) {
    const candidates = []
    for (let p = 0; p < population; p++) {
      const w = new Float64Array(dims)
      for (let d = 0; d < dims; d++) w[d] = mean[d] + sigma[d] * gaussian(rng)
      const score = evalCEM(env, w, { horizon, dt })
      candidates.push({ w, score })
    }
    candidates.sort((a, b) => b.score - a.score)
    const top = candidates.slice(0, Math.min(elite, candidates.length))
    const nextMean = new Float64Array(dims)
    for (const { w } of top) for (let d = 0; d < dims; d++) nextMean[d] += w[d] / top.length
    const nextSigma = new Float64Array(dims)
    for (let d = 0; d < dims; d++) {
      let variance = 0
      for (const { w } of top) variance += (w[d] - nextMean[d]) ** 2
      nextSigma[d] = Math.max(0.02, Math.sqrt(variance / top.length) * 0.95 + 0.01)
    }
    mean = nextMean
    sigma = nextSigma
    if (candidates[0].score > best.score) {
      best = { weights: candidates[0].w, score: candidates[0].score, generation: g + 1 }
    }
    scores.push(Math.round(candidates[0].score * 10) / 10)
    if (trace && (g + 1) % Math.ceil(generations / 4) === 0) {
      console.log(`  cem gen ${g + 1}/${generations} best=${best.score.toFixed(1)} genTop=${candidates[0].score.toFixed(1)}`)
    }
  }
  return {
    weights: best.weights, nF, nA, bestEvalScore: best.score,
    bestGeneration: best.generation, trainGenerations: generations, scores, dt, horizon,
  }
}

export function cemPolicy(env, trained) {
  const { weights, nF } = trained
  return {
    meta: { bestEvalScore: trained.bestEvalScore },
    act(state, env) {
      const legal = legalIndices(env, state)
      const phi = env.features(state)
      let best = legal[0]
      let bestScore = -Infinity
      for (const a of legal) {
        const s = linearScores(weights, phi, a, nF)
        if (s > bestScore) { bestScore = s; best = a }
      }
      env.actions[best].apply(state)
    },
  }
}

// =====================================================================
// 3. REINFORCE policy gradient (linear softmax over features)
// =====================================================================

function softmaxLegal(logits, legal) {
  let max = -Infinity
  for (const a of legal) if (logits[a] > max) max = logits[a]
  let sum = 0
  const p = new Float64Array(logits.length)
  for (const a of legal) { p[a] = Math.exp(logits[a] - max); sum += p[a] }
  for (const a of legal) p[a] /= sum
  return p
}

export function reinforcePolicy(env, trained) {
  const { weights, nF } = trained
  return {
    meta: { episodes: trained.episodes, avgReturn: trained.avgReturn },
    act(state, env) {
      const legal = legalIndices(env, state)
      const phi = env.features(state)
      let best = legal[0]
      let bestScore = -Infinity
      for (const a of legal) {
        const s = linearScores(weights, phi, a, nF)
        if (s > bestScore) { bestScore = s; best = a }
      }
      env.actions[best].apply(state)
    },
  }
}

/**
 * REINFORCE with mean baseline: sample actions from the softmax policy,
 * compute discounted returns from score changes, and apply the score-function
 * gradient to a linear softmax policy.
 */
export function trainREINFORCE(env, {
  episodes = 260,
  horizon = env.horizon,
  dt = env.id === 'factory' ? 1 : 2,
  seed = 11,
  lr = 0.03,
  gamma = 0.985,
  trace = false,
} = {}) {
  const rng = seededRng(seed)
  const nF = env.features(env.create()).length
  const nA = env.actions.length
  const weights = new Float64Array(nA * nF)
  const rewardScale = env.id === 'swarm' ? 500 : 100
  let baseline = 0
  let lastReturn = 0
  let best = { weights: new Float64Array(weights), score: -Infinity, episode: 0 }
  const evalEvery = Math.max(5, Math.floor(episodes / 12))
  for (let ep = 0; ep < episodes; ep++) {
    const state = env.create()
    let score = env.score(state)
    const steps = []
    for (let t = 0; t < horizon; t += dt) {
      const legal = legalIndices(env, state)
      const phi = env.features(state)
      const logits = new Float64Array(nA)
      for (const a of legal) logits[a] = linearScores(weights, phi, a, nF)
      const probs = softmaxLegal(logits, legal)
      let r = rng()
      let action = legal[legal.length - 1]
      for (const a of legal) { r -= probs[a]; if (r <= 0) { action = a; break } }
      env.actions[action].apply(state)
      env.advance(state, dt)
      const nextScore = env.score(state)
      const reward = (nextScore - score) / rewardScale
      score = nextScore
      // gradient direction components (1[a*] - p) for each legal action
      const d = new Float64Array(nA)
      for (const a of legal) d[a] = -probs[a]
      d[action] += 1
      steps.push({ phi, d, reward })
    }
    let G = 0
    const returns = new Array(steps.length)
    for (let i = steps.length - 1; i >= 0; i--) {
      G = steps[i].reward + gamma * G
      returns[i] = G
    }
    lastReturn = returns.length ? returns[0] : 0
    const advScale = Math.max(1, Math.abs(lastReturn))
    for (let i = 0; i < steps.length; i++) {
      const adv = (returns[i] - baseline) / advScale
      const { phi, d } = steps[i]
      for (let a = 0; a < nA; a++) {
        if (d[a] === 0) continue
        const base = a * nF
        const step = lr * adv * d[a]
        for (let f = 0; f < nF; f++) weights[base + f] += step * phi[f]
      }
    }
    baseline = 0.95 * baseline + 0.05 * lastReturn
    if ((ep + 1) % evalEvery === 0 || ep === episodes - 1) {
      const greedyScore = evalCEM(env, weights, { horizon, dt })
      if (greedyScore > best.score) {
        best = { weights: new Float64Array(weights), score: greedyScore, episode: ep + 1 }
      }
    }
    if (trace && (ep + 1) % Math.ceil(episodes / 4) === 0) {
      console.log(`  reinforce ep ${ep + 1}/${episodes} return=${lastReturn.toFixed(3)} baseline=${baseline.toFixed(3)} best=${best.score.toFixed(1)}`)
    }
  }
  return { weights: best.weights, nF, nA, episodes, horizon, avgReturn: lastReturn, bestScore: best.score, bestEpisode: best.episode, dt }
}
