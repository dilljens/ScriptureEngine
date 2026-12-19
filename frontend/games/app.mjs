import { game as factory } from './factory/game.mjs';
import { game as defense } from './defense/game.mjs';
import { game as swarm } from './reverse-defense/game.mjs';
import { createLab } from './lab.mjs';
import { entries, opening, transfer } from './biblical-hebrew.mjs';
import { nextStudyPrompt } from '../game-ui/study-order.mjs';
import { lockPageZoom } from '../src/lib/page-zoom.js';

lockPageZoom();
import { isSoundOn, toggleSound, sound } from './effects.mjs';

const $ = id => document.getElementById(id);
const modules = { factory, defense, swarm };
const categories = { factory: '01 / Automation', defense: '02 / Tower defense', swarm: '03 / Reverse tower defense' };
const playtest = new URLSearchParams(location.search).has('playtest');
const key = `idle-lab.v1${playtest ? '.playtest' : ''}`;
function load() {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}
const saved = load();
let offset = playtest ? Math.max(0, ...Object.values(saved?.games ?? {}).map(slot => (slot?.at ?? 0) - Date.now())) : 0;
const now = () => Date.now() + offset;
const lab = createLab(modules, saved, now());
let view;
let timer;
let frameCount = 0;

function save() {
  try { localStorage.setItem(key, JSON.stringify(lab.data)); }
  catch { $('save-status').textContent = 'This browser blocked saving. Progress may not survive a reload.'; }
}

function showReturn({ seconds, earned, label }) {
  const whole = Math.floor(earned);
  $('return-note').textContent = whole > 0 && seconds >= 2
    ? `While you were away: +${whole.toLocaleString()} ${label}.`
    : 'Other games keep earning while you play here.';
}

function mount(report) {
  view?.dispose?.();
  view = null;
  document.body.dataset.currentGame = lab.active;
  $('game-title').textContent = modules[lab.active].title;
  $('game-category').textContent = categories[lab.active];
  for (const button of document.querySelectorAll('[data-game]')) {
    if (button.dataset.game === lab.active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('game').replaceChildren();
  const root = document.createElement('div');
  $('game').append(root);
  view = modules[lab.active].mount(root, lab.state, { changed() { view?.render(); save(); } });
  view.render();
  showReturn(report);
  save();
}

for (const button of document.querySelectorAll('[data-game]')) button.addEventListener('click', () => {
  const report = lab.switchGame(button.dataset.game, now());
  if (!report) return;
  mount(report);
  window.scrollTo(0, 0);
});

function startTimer() {
  clearInterval(timer);
  timer = setInterval(() => {
    lab.tick(now());
    view.render();
    if (++frameCount % 20 === 0) save();
  }, 100);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearInterval(timer);
    lab.tick(now());
  } else {
    showReturn(lab.resume(now()));
    view.render();
    startTimer();
  }
  save();
});
window.addEventListener('pagehide', save);

if (playtest) {
  $('advance').hidden = false;
  $('save-status').textContent = 'Fast-forward mode uses a separate save.';
  $('advance').addEventListener('click', () => {
    offset += 60_000;
    showReturn(lab.resume(now()));
    view.render();
    save();
  });
}

const words = entries.map(({ id, headword, gloss, reading }, i) => ({
  id: `word:${id}`, text: headword, question: 'What is a common meaning of this form?', answer: gloss,
  hint: reading, explanation: `${headword} — ${gloss}.`, ref: 'Common words',
  distractors: [3, 9, 13].map(step => entries[(i + step) % entries.length].gloss),
}));
const decks = { passages: opening, words, check: [transfer] };
let mode = 'passages';
let card;
let answered;

function counts() {
  const known = [...opening, ...words].filter(item => lab.data.study[item.id]?.correct > 0).length;
  $('practice-count').textContent = `${known} practiced across games`;
}

function paintSound() {
  const btn = $('sound');
  if (!btn) return;
  const on = isSoundOn();
  btn.textContent = on ? 'Sound on' : 'Muted';
  btn.setAttribute('aria-pressed', String(on));
}
$('sound')?.addEventListener('click', () => {
  const on = toggleSound();
  if (on) sound('tap');
  paintSound();
});
paintSound();

function drawQuestion() {
  const deck = decks[mode];
  card = nextStudyPrompt(deck, lab.data.study, answered ? card : null);
  answered = false;
  $('study-question').textContent = card.question;
  $('study-verse').textContent = card.text;
  $('study-source').textContent = mode === 'words' ? card.ref : `${card.ref} · excerpt`;
  $('guide').open = false;
  $('study-hint').textContent = card.hint;
  $('study-feedback').textContent = mode === 'check' ? 'Save this new excerpt for tomorrow. It doesn’t give a game bonus.' : '';
  $('study-next').hidden = true;
  const labels = [...new Set(card.distractors.filter(option => option !== card.answer))];
  labels.splice(Math.floor(Math.random() * (labels.length + 1)), 0, card.answer);
  $('study-choices').replaceChildren(...labels.map(label => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (mode === 'check') {
      button.dir = 'rtl';
      button.lang = 'he';
    }
    button.addEventListener('click', () => grade(label));
    return button;
  }));
}

function grade(chosen) {
  if (answered) return;
  answered = true;
  const right = chosen === card.answer;
  const bonus = mode === 'check' ? '' : lab.answer(card.id, right);
  sound(right ? 'coin' : 'fail');
  for (const button of $('study-choices').children) {
    button.disabled = true;
    if (button.textContent === card.answer) button.dataset.correct = 'true';
  }
  $('study-feedback').textContent = `${right ? 'Correct.' : 'Not quite.'} ${card.explanation}${bonus ? ` · Bonus: ${bonus}` : ''}`;
  $('study-next').textContent = mode === 'check' ? 'Back to Genesis' : 'Next prompt';
  $('study-next').hidden = false;
  $('study-next').focus();
  counts();
  view.render();
  save();
}

function setMode(id) {
  mode = id;
  for (const button of document.querySelectorAll('[data-mode]')) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  drawQuestion();
}
for (const button of document.querySelectorAll('[data-mode]')) button.addEventListener('click', () => {
  if (button.dataset.mode !== mode) setMode(button.dataset.mode);
});
$('study-next').addEventListener('click', () => {
  if (mode === 'check') setMode('passages');
  else drawQuestion();
  $('study-choices').querySelector('button')?.focus();
});
document.querySelector('.lab-practice-link').addEventListener('click', () => { $('practice').open = true; });

mount(lab.resume(now()));
drawQuestion();
counts();
if (!document.hidden) startTimer();
