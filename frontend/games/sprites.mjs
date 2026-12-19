// Shared SVG sprite sheet. One hidden <defs> block per mounted game; entities
// instantiate the reusable <g> templates with <use href="#...">. Colors are
// CSS custom properties so host themes override tokens, not shape markup.
// Kept dependency-free so the games still run from a plain static server.
export const SPRITE_SHEET = `
<svg class="lab-sprites" width="0" height="0" aria-hidden="true" focusable="false">
  <defs>
    <g id="lab-stick-runner">
      <circle cx="0" cy="-27" r="5" fill="var(--ss-head-fill, #241c19)"/>
      <line x1="0" y1="-22" x2="0" y2="-10"/>
      <line x1="-7" y1="-17" x2="7" y2="-13"/>
      <line x1="0" y1="-10" x2="-6" y2="0"/>
      <line x1="0" y1="-10" x2="7" y2="-1"/>
    </g>
    <g id="lab-stick-shield">
      <circle cx="0" cy="-27" r="5" fill="var(--ss-head-fill, #241c19)"/>
      <line x1="0" y1="-22" x2="0" y2="-10"/>
      <line x1="-7" y1="-17" x2="7" y2="-13"/>
      <line x1="0" y1="-10" x2="-6" y2="0"/>
      <line x1="0" y1="-10" x2="7" y2="-1"/>
      <path d="M5 -25 L13 -21 L13 -11 L5 -6 Z" fill="var(--ss-shield-fill, #8fb0a0)" fill-opacity="var(--ss-shield-opacity, .55)"/>
    </g>
    <g id="lab-stick-captain">
      <circle cx="0" cy="-27" r="5" fill="var(--ss-head-fill, #241c19)"/>
      <line x1="0" y1="-22" x2="0" y2="-10"/>
      <line x1="-7" y1="-17" x2="7" y2="-13"/>
      <line x1="0" y1="-10" x2="-6" y2="0"/>
      <line x1="0" y1="-10" x2="7" y2="-1"/>
      <path d="M-8 -23 L0 -33 L8 -23 Z" fill="var(--ss-cape-fill, var(--ss-accent, #b5542e))"/>
      <line x1="6" y1="-19" x2="16" y2="-25" stroke="var(--ss-blade-stroke, var(--ss-ink, #233029))" stroke-width="2" stroke-linecap="round"/>
    </g>
  </defs>
</svg>`;

export const STICK_SPRITE = { runner: 'lab-stick-runner', shield: 'lab-stick-shield', captain: 'lab-stick-captain' };
