export const MAX_IDLE_SECONDS = 8 * 60 * 60;
const SAVE_VERSION = 1;
const LIVE_GAP_MS = 4_000;

export function createLab(modules, previous, now) {
  const saved = previous?.version === SAVE_VERSION ? previous : null;
  const ids = Object.keys(modules);
  const data = {
    version: SAVE_VERSION,
    active: ids.includes(saved?.active) ? saved.active : ids[0],
    games: Object.fromEntries(ids.map(id => {
      const slot = saved?.games?.[id];
      return [id, slot?.state && typeof slot.state === 'object' && Number.isFinite(slot.at)
        ? slot : { state: modules[id].create(), at: now }];
    })),
    study: saved?.study && typeof saved.study === 'object' && !Array.isArray(saved.study) ? saved.study : {},
  };

  function advance(id, now, away, keepAttempt = false) {
    const slot = data.games[id];
    const module = modules[id];
    const elapsed = Number.isFinite(now) ? Math.max(0, now - slot.at) : 0;
    const seconds = Math.min(elapsed / 1000, MAX_IDLE_SECONDS);
    const before = module.snapshot(slot.state);
    if (seconds > 0) {
      module.advance(slot.state, seconds, {
        offline: away || elapsed > LIVE_GAP_MS,
        keepAttempt: keepAttempt || elapsed <= LIVE_GAP_MS,
      });
      slot.at = now;
    }
    const after = module.snapshot(slot.state);
    return { seconds, earned: Math.max(0, after.currency - before.currency), label: after.currencyLabel };
  }

  return {
    data,
    get active() { return data.active; },
    get state() { return data.games[data.active].state; },
    tick(now) { return advance(data.active, now, false); },
    resume(now) { return advance(data.active, now, true); },
    switchGame(id, now) {
      if (!ids.includes(id) || id === data.active) return null;
      advance(data.active, now, false);
      data.active = id;
      // In-app switching farms the elapsed time without advancing or losing a push.
      return advance(id, now, true, true);
    },
    answer(cardId, correct) {
      const prior = Object.hasOwn(data.study, cardId) ? data.study[cardId] : {};
      const record = { attempts: (prior?.attempts ?? 0) + 1, correct: (prior?.correct ?? 0) + Number(correct) };
      Object.defineProperty(data.study, cardId, { enumerable: true, configurable: true, writable: true, value: record });
      return correct && record.correct === 1 ? modules[data.active].rewardStudy(data.games[data.active].state) : '';
    },
  };
}
