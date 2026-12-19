# Game brief (template + current Idle Lab briefs)

Copy the template for a new game. Keep it to one screen so an agent can load
it whole and regenerate the game from it.

## Template

- **Title / fantasy:** one sentence on who the player is and what they do.
- **Core verb loop:** what the player does every few seconds (tap? choose?
  watch and steer?) and why it feels good.
- **Win / lose / endless:** the goal and what happens when you fail.
- **Economy:** currencies (source/sink), pacing targets (first purchase < 60 s,
  first "wow"/clear, full run length).
- **Depth layers:** upgrades, choices/trade-offs, contracts/milestones,
  endless ladder, prestige/meta (only if it earns its complexity).
- **Active vs idle:** what happens passively; what an engaged player gets.
- **Art & motion tokens:** palette, shapes, icon style, animation idiom
  (e.g. hand-drawn vector + paper/steel textures), screen-shake policy.
- **Audio cues:** which events make which sound; mute control.
- **Mobile / iPhone rules:** 390×844 first, tap targets ≥ 44 px, no sideways
  scroll, fixed bottom tab bar clearance, safe-area padding, reduced motion.
- **Save shape + migration:** localStorage version, additive fields, old-save
  defaults, offline catch-up cap and efficiency (no offline clears).
- **Tests / invariants:** deterministic sim splits, JSON round-trip, offline
  never clears, pacing milestones, Playwright desktop + phone.
- **Out of scope:** explicit non-goals.

## Current Idle Lab briefs

### Orbital Junkyard — Factory (`frontend/games/factory/`)
- **Fantasy:** reclaim a scrap belt; tugs collect, rigs sort, furnaces ship
  parts for colony credits.
- **Loop:** watch scrap/parts buffers; buy the bottleneck upgrade; choose one
  doctrine at 60 credits; deliver contracts.
- **Economy:** credits. Pacing: first upgrade 18 cr (seconds), first contract
  20 shipped (~1 min), 5 fixed contracts (20/75/220/600/1600) then x2.6 goals.
- **Depth:** 4 upgrades (Tug fleet, Sorting rig, Furnace line, Cargo bays —
  +4 hold and +6% sorting yield per level), doctrines (Haul +60% extraction /
  -10% shipment value vs Assay +30% shipment value / -30% furnace speed; the
  better pick depends on whether extraction or processing is the bottleneck),
  contracts chain, and endless **blueprints**: after Contract 5, recycle the
  line (resets shop/credits/doctrine/run contracts, keeps lifetime totals) for
  a permanent Foundry (+12% shipment value/level) or Logistics (+20%
  extraction/level) blueprint level.
- **Idle:** full rate offline at 50% for 8 h cap; visible starved/backed-up
  chips.
- **Art/motion:** dark steel + grid ("salvage deck"), teal/amber/pink stage
  accents; animated pipe dashes when active; contract progress bar.
- **Audio:** buy/contract chimes, purchase floaters; sound toggle.
- **Mobile:** 3 stage cards then 2×2 shop + 2 doctrine cards; contract above.

### Mothlight — Defense (`frontend/games/defense/`)
- **Fantasy:** hold a lantern core at the forest's edge against moth waves.
- **Loop:** farm a clear for motes or push the next wave; build/upgrade two
  socket towers; fall back to farm before the core breaks.
- **Win/lose/endless:** campaign waves 1–5 (wave 5 boss), then endless nights
  scale HP/count/speed with a boss every 5th night and rotate deterministic
  modifiers every three nights: Swift (fast/frail), Armored (+3 moth armor
  that only Beacons ignore), Dense (more, softer targets for Flare splash).
  Push failure returns to farm (core resets next push), no offline wave clears.
- **Towers:** Lamp (fast, weak vs armored boss), Beacon (heavy, boss
  priority), Flare (splash); max level 5; upgrade cost 18+10×level.
- **Depth:** tower composition vs enemy waves, farm-vs-push risk, total-info
  next-wave preview, boss armor rule, and per-socket targeting (`First` vs
  `Strong`; Beacons still prioritize bosses); endless modifiers rotate
  Swift/Armored/Dense/Splitting (Splitting moths spawn two frail splitlings
  when downed; Flare splash cleans them up; Beacons ignore Armored armor).
- **Art/motion:** painted forest/trail SVG (host skin), warm lantern glow,
  core pulse/hurt, moths color by HP; hit sparks, damage floaters, core shake.
- **Audio:** buy/upgrade, push/farm, hit, boss sting, hurt, clear, fail.

### Stick Swarm — Reverse tower defense (`frontend/games/reverse-defense/`)
- **Fantasy:** command an auto-marching stick swarm against five defended
  forts (reverse tower defense); upgrade the spawner, not individual units.
- **Loop:** read the current fort's lane guards and switch route (upper short
  vs lower long; Split is a weak default), buy spawner upgrades, use Rally
  when ready, watch units break bases.
- **Win/lose/endless:** clear bases 1–5 (boss fort 5), then victory/farm at
  base 5; no offline new clears.
- **Depth:** 6 upgrades with steep cost curves so choices stay live through the
  run (Runners, Shield escorts, Blades, Plating, Pace, War banner → captains
  every 7th spawn), Rally active ability (5 s boost, 24 s cooldown, banner
  scales it), alternating lane guard markers (light ×0.4 / heavy ×4; the safe
  lane alternates across forts, and one fort damage pool is shared across
  occupied lanes so splitting/alternating never doubles incoming fire), and
  formation orders (Swarm balanced, Shieldwall +35% HP/-10% speed, Vanguard
  +15% damage/+2% speed/-18% HP — applied to newly spawned units).
- **Art/motion:** graph-paper/sketch style, valley background, unit bob,
  shields/capes/blades, damage floaters, death puffs, base break burst.
- **Audio:** buy, tap, rally, hit, clear, victory.
