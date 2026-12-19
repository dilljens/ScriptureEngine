// Procedural juice: WebAudio sound effects and lightweight DOM/SVG feedback.
// No assets, no dependencies, and every browser API is optional so Node tests
// (and reduced-motion users) can import and call this safely.

const STORE_KEY = 'idle-lab.sound';
let ctx = null;
let soundOn = null;

function storage() {
  try { return globalThis.localStorage; } catch { return null; }
}

export function isSoundOn() {
  if (soundOn === null) {
    let stored = null;
    try { stored = storage()?.getItem(STORE_KEY) ?? null; } catch { stored = null; }
    soundOn = stored !== 'off';
  }
  return soundOn;
}

export function setSoundOn(on) {
  soundOn = Boolean(on);
  try { storage()?.setItem(STORE_KEY, soundOn ? 'on' : 'off'); } catch { /* private mode */ }
  return soundOn;
}

export function toggleSound() {
  return setSoundOn(!isSoundOn());
}

function audioContext() {
  if (!isSoundOn()) return null;
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC) return null;
  if (!ctx) {
    try { ctx = new AC(); } catch { return null; }
  }
  if (ctx.state === 'suspended') {
    try { ctx.resume(); } catch { /* needs a gesture; next call retries */ }
  }
  return ctx;
}

function tone(c, freq, endFreq, dur, type = 'sine', gain = 0.04, when = 0) {
  const t0 = c.currentTime + when;
  const osc = c.createOscillator();
  const amp = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (endFreq && endFreq !== freq) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, endFreq), t0 + dur);
  }
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(gain, t0 + Math.min(0.02, dur / 3));
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(amp);
  amp.connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.03);
}

function noise(c, dur, gain = 0.025, when = 0) {
  const t0 = c.currentTime + when;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buffer = c.createBuffer(1, len, c.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource();
  const amp = c.createGain();
  src.buffer = buffer;
  amp.gain.value = gain;
  src.connect(amp);
  amp.connect(c.destination);
  src.start(t0);
}

const SOUNDS = {
  tap: (c) => { tone(c, 520, 660, 0.06, 'triangle', 0.035); },
  buy: (c) => {
    tone(c, 330, 440, 0.08, 'triangle', 0.05);
    tone(c, 494, 660, 0.1, 'triangle', 0.045, 0.06);
  },
  upgrade: (c) => {
    tone(c, 392, 523, 0.09, 'triangle', 0.05);
    tone(c, 523, 784, 0.12, 'triangle', 0.05, 0.07);
  },
  coin: (c) => {
    tone(c, 1320, 1760, 0.08, 'square', 0.018);
    tone(c, 1760, 1320, 0.07, 'square', 0.014, 0.06);
  },
  hit: (c) => { noise(c, 0.04, 0.022); tone(c, 180, 90, 0.06, 'square', 0.018); },
  hurt: (c) => { tone(c, 110, 60, 0.22, 'sawtooth', 0.045); noise(c, 0.12, 0.03); },
  clear: (c) => {
    [523, 659, 784, 1047].forEach((f, i) => tone(c, f, f, 0.14, 'triangle', 0.04, i * 0.07));
  },
  fail: (c) => { tone(c, 330, 160, 0.3, 'sawtooth', 0.04); },
  rally: (c) => { tone(c, 330, 990, 0.28, 'sawtooth', 0.032); },
  boss: (c) => { tone(c, 70, 45, 0.5, 'sawtooth', 0.045); },
  contract: (c) => {
    [392, 523, 659].forEach((f, i) => tone(c, f, f, 0.16, 'sine', 0.045, i * 0.08));
  },
  victory: (c) => {
    [523, 659, 784, 1047, 1319].forEach((f, i) => tone(c, f, f * 1.01, 0.18, 'triangle', 0.04, i * 0.09));
    noise(c, 0.18, 0.02, 0.02);
  },
};

export function sound(name) {
  const c = audioContext();
  const play = c && SOUNDS[name];
  if (!play) return;
  try { play(c); } catch { /* audio is polish, never fatal */ }
}

function reducedMotion() {
  try { return Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches); } catch { return false; }
}

function svgEl(svg, tag, attrs) {
  const doc = svg?.ownerDocument;
  if (!doc || typeof doc.createElementNS !== 'function') return null;
  try {
    const node = doc.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
    return node;
  } catch { return null; }
}

export function fxLayer(svg) {
  if (!svg || typeof svg.appendChild !== 'function') return null;
  let layer = typeof svg.querySelector === 'function' ? svg.querySelector('[data-fx]') : null;
  if (!layer) {
    layer = svgEl(svg, 'g', { 'data-fx': '', 'aria-hidden': 'true', class: 'lab-fx' });
    if (!layer) return null;
    svg.appendChild(layer);
  }
  return layer;
}

/** Floating text at SVG user-space (x, y). No-op without a real SVG DOM. */
export function floatText(svg, x, y, text, { color = '#ffe08a', dur = 900, size = 15 } = {}) {
  const layer = fxLayer(svg);
  if (!layer) return;
  const group = svgEl(svg, 'g', { transform: `translate(${Number(x).toFixed(1)} ${Number(y).toFixed(1)})` });
  const node = svgEl(svg, 'text', {
    x: 0, y: 0, class: 'lab-float', fill: color, 'font-size': size, 'text-anchor': 'middle',
  });
  if (!group || !node) return;
  node.textContent = String(text);
  group.appendChild(node);
  layer.appendChild(group);
  const remove = () => group.remove?.();
  if (typeof group.animate === 'function' && !reducedMotion()) {
    try {
      const anim = group.animate([
        { opacity: 0, transform: 'translateY(4px) scale(.9)' },
        { opacity: 1, offset: 0.18, transform: 'translateY(-6px) scale(1.05)' },
        { opacity: 0, transform: 'translateY(-30px) scale(1)' },
      ], { duration: dur, easing: 'cubic-bezier(.2,.7,.3,1)' });
      anim.onfinish = remove;
      anim.oncancel = remove;
      setTimeout(remove, dur + 250);
      return;
    } catch { /* fall through to removal */ }
  }
  setTimeout(remove, reducedMotion() ? 500 : 650);
}

/** Small radial particle burst around SVG user-space (x, y). */
export function burst(svg, x, y, { color = '#ffe08a', count = 7, spread = 34, dur = 520, r = 2.4 } = {}) {
  const layer = fxLayer(svg);
  if (!layer) return;
  const animate = !reducedMotion();
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.6;
    const dist = spread * (0.55 + Math.random() * 0.7);
    const dot = svgEl(svg, 'circle', {
      cx: Number(x).toFixed(1), cy: Number(y).toFixed(1),
      r: (r * (0.6 + Math.random() * 0.6)).toFixed(1), fill: color, class: 'lab-spark',
    });
    if (!dot) continue;
    layer.appendChild(dot);
    const remove = () => dot.remove?.();
    if (animate && typeof dot.animate === 'function') {
      try {
        const dx = Math.cos(angle) * dist;
        const dy = Math.sin(angle) * dist;
        const anim = dot.animate([
          { transform: 'translate(0px, 0px) scale(1)', opacity: 1 },
          { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(.35)`, opacity: 0 },
        ], { duration: dur + Math.random() * 160, easing: 'cubic-bezier(.15,.7,.3,1)' });
        anim.onfinish = remove;
        anim.oncancel = remove;
        setTimeout(remove, dur + 420);
        continue;
      } catch { /* fall through */ }
    }
    setTimeout(remove, 300);
  }
}

/** Board-level screen shake (class-driven; CSS owns the movement). */
export function shake(root, cls = 'is-shaking', ms = 240) {
  if (!root || typeof root.classList?.add !== 'function' || reducedMotion()) return;
  root.classList.remove(cls);
  root.classList.add(cls);
  setTimeout(() => root.classList.remove(cls), ms);
}

/** Scale pulse on a DOM element (money counter, purchase button...). */
export function pop(el) {
  if (!el || reducedMotion() || typeof el.animate !== 'function') return;
  try {
    el.animate([
      { transform: 'scale(1)' },
      { transform: 'scale(1.14)' },
      { transform: 'scale(1)' },
    ], { duration: 220, easing: 'ease-out' });
  } catch { /* ignore */ }
}
