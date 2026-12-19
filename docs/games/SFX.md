# SFX recipe bank & audio conventions

All audio is synthesized at runtime in `frontend/games/effects.mjs` with
WebAudio oscillators/noise — no audio files, no network. The sound toggle
(`Sound on` / `Muted`, persisted in `localStorage`) gates everything; audio
context is created/resumed only after a user gesture; all browser APIs are
optional so Node tests and reduced-motion contexts no-op safely.

## Recipes in `effects.mjs` (`SOUNDS`)

| Cue | Recipe (oscillator/noise) | Used for |
|---|---|---|
| `tap` | triangle 520→660 Hz, 60 ms | plain button/route toggles |
| `buy` | triangle 330→440 + 494→660 Hz, 80/100 ms | upgrades / new tower |
| `upgrade` | triangle 392→523 + 523→784 Hz, 90/120 ms | tower upgrade / blueprint recycle |
| `coin` | square 1320→1760 + 1760→1320 Hz | coin/credit chime |
| `hit` | filtered noise 40 ms + square 180→90 Hz | hits / kills |
| `hurt` | sawtooth 110→60 Hz + noise 120 ms | leak / core damage |
| `clear` | triangle arpeggio 523/659/784/1047 Hz | wave/base clear |
| `victory` | triangle arpeggio 523→1319 Hz + noise 180 ms | Stick Swarm boss fort secured |
| `fail` | sawtooth 330→160 Hz, 300 ms | push failed |
| `rally` | sawtooth 330→990 Hz, 280 ms | Stick Swarm Rally |
| `boss` | sawtooth 70→45 Hz, 500 ms | boss enters |
| `contract` | sine 392/523/659 Hz | factory contract delivered |

Rules for new cues: keep them short (<~0.5 s), generated in `effects.mjs`
(`tone`/`noise`), invoked from `game.mjs` handlers or view-diff `emitFx`, never
from pure simulation functions; add the row here and keep volume modest
(`gain ≤ ~0.05`). Respect the mute toggle automatically through `sound()`.

## Music loop decision

No background music loop is shipped. Current idle loops are short-session
browser side games; an always-on bed adds AudioContext lifecycle, autoplay and
save-state complexity for little value. Revisit only if a game needs
tempo-locked audio (e.g. rhythm mechanic) or a <~100 KB offline track with an
explicit mute/fade contract; log any asset in `ASSETS.md` first.
