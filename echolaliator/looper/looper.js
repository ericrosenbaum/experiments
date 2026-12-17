// Echolaliator, looper version. Headphones on: every sound you make goes into
// the bank, gets cut into notes, and is worked into a loop that never stops.
//
// The loop is six tracks of sixteenth-note cells (see pattern.js). The
// scheduler reads the cells a moment before each step sounds, so anything
// written ahead of the playhead is heard on this pass, not the next.
import { createAudioIO } from '../shared/audio-io.js';
import { Segmenter, rmsDb } from '../shared/segmenter.js';
import { makePhrase, pitchColor } from '../shared/phrase.js';
import { noteName, NOTE_NAMES } from '../analysis.js';
import * as G from './pattern.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const any = (a) => a[Math.floor(Math.random() * a.length)];
const chance = (p) => Math.random() < p;

// ---------- settings: every one of these is a button on screen ----------
const CHOICES = [
  { key: 'density', label: 'How busy', opts: ['Sparse', 'Medium', 'Busy'], redo: true },
  { key: 'dynamics', label: 'Loud and soft', opts: ['Flat', 'Accents', 'Funky'], redo: true },
  { key: 'swing', label: 'Swing', opts: ['Off', 'Light', 'Heavy'] },
  { key: 'evolve', label: 'Changes by itself', opts: ['Never', 'Slowly', 'Often', 'Constantly'] },
  { key: 'scale', label: 'Scale', opts: Object.keys(G.SCALES) },
  { key: 'bars', label: 'Loop length', opts: ['1 bar', '2 bars'] },
];
const SWITCHES = [
  { key: 'bass', label: 'Bass' },
  { key: 'chord', label: 'Chords' },
  { key: 'lead', label: 'Melody' },
  { key: 'bends', label: 'Pitch bends' },
  { key: 'borrow', label: 'Borrow tunes I sing' },
];
const DEFAULTS = { threshold: -38, bpm: 96, density: 1, dynamics: 2, swing: 0, evolve: 2, scale: 0, bars: 1, bass: true, chord: true, lead: true, bends: true, borrow: true };
const STORE = 'echolaliator-looper-v1';
// A chord is one sound layered at several pitches, so that sound has to be a
// steady, clearly pitched, held note: at least a quarter of a second, pitched
// nearly throughout, and not wandering.
const chordable = (c) => !!c.held && c.held.dur >= 0.25 && c.held.solid >= 0.9 && c.held.wobble <= 0.35;
const S = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(STORE) || '{}'));
const save = () => localStorage.setItem(STORE, JSON.stringify(S));
const SWING = [0, 0.16, 0.33]; // how late the off sixteenths are, in steps
const EVOLVE_BARS = [0, 8, 2, 1]; // bars between changes

// ---------- state ----------
const bank = [];
const TRACKS = [
  { id: 'kick', name: 'Kick', drum: true, h: 26 }, { id: 'snare', name: 'Snare', drum: true, h: 26 }, { id: 'hat', name: 'Hat', drum: true, h: 26 },
  { id: 'bass', name: 'Bass', h: 34 }, { id: 'chord', name: 'Chords', h: 42 }, { id: 'lead', name: 'Melody', h: 58 },
].map((t) => ({ ...t, sounds: [], cells: [], once: new Map(), mute: false, shift: 0, restUntil: 0, flash: 0 }));
const T = Object.fromEntries(TRACKS.map((t) => [t.id, t]));
let steps = 16 * (S.bars + 1), harmony = null, keyPc = null, tempoTouched = false;
let playing = false, listening = false, nextStep = 0, nextTime = 0, barCount = 0, timer = null;
const played = []; // { n, t }: which step sounds when, for drawing the playhead
let seg = null, levelDb = -100, selected = null;

const io = createAudioIO({ headphones: true, onChunk });
const scale = () => G.SCALES[CHOICES[4].opts[S.scale]];
const feel = () => ({ density: S.density, dynamics: S.dynamics });
const stepDur = () => 60 / S.bpm / 4;
const pool = () => bank.flatMap((p) => p.cuts);
const enabled = (t) => t.drum || S[t.id];

// ---------- the news line: what it just did ----------
function say(text) {
  const li = el('li', '', text);
  $('news').prepend(li);
  while ($('news').children.length > 3) $('news').lastChild.remove();
}
const num = (p) => 'sound ' + p.id;
const NO_CHORD = 'No chords yet: they need one steady, clearly pitched note held for a quarter of a second or more.';
const the = (t, verb = true) => `the ${t.name.toLowerCase()}${verb ? (t.id === 'chord' ? ' are' : ' is') : ''}`;

// ---------- casting: which sound plays which part ----------
// Ranked best first for a role. Kick wants the darkest attack, hat the
// brightest, snare the noisiest; bass, chords and melody want a clear pitch.
function ranked(role, cuts) {
  const score = {
    kick: (c) => c.centroid,
    hat: (c) => -c.centroid,
    snare: (c) => -c.flat,
    bass: (c) => (c.pitch != null ? c.pitch : 200 + c.centroid / 100),
    chord: (c) => -c.held.dur, // only ever given held notes; longest first
    lead: (c) => (c.pitch != null ? -Math.min(c.dur, 0.5) : 2),
  }[role];
  return [...cuts].sort((a, b) => score(a) - score(b));
}
function cast(t, from = pool(), fresh = false) {
  if (t.id === 'chord') {
    from = from.filter(chordable);
    if (!from.length && !t.sounds.every(chordable)) t.sounds = []; // nothing fit for chords: they wait
  }
  if (!from.length) return;
  let r = ranked(t.id, from);
  if (fresh && r.length > 1) r = r.filter((c) => c !== t.sounds[0]);
  const top = r.slice(0, Math.max(1, Math.ceil(r.length / 4)));
  t.sounds = [any(top)];
  t.flash = performance.now();
  tuneDrums();
}
// With few sounds to go round, the same one has to be kick, snare and hat:
// then the kick plays it low and the hat plays it high.
function tuneDrums() {
  const k = T.kick.sounds[0], s = T.snare.sounds[0], h = T.hat.sounds[0];
  T.kick.shift = k && (k === s || k === h || k.phrase === (s && s.phrase)) ? -12 : 0;
  T.hat.shift = h && (h === s || h === k || h.phrase === (s && s.phrase)) ? 12 : 0;
}
function setKey(cut) {
  if (keyPc != null || cut.pitch == null) return;
  keyPc = ((Math.round(cut.pitch) % 12) + 12) % 12;
  renderKey();
}
const renderKey = () => { $('key').textContent = keyPc == null ? 'Key: waiting for a sung or played note' : `Key: ${NOTE_NAMES[keyPc]} (from the first clear note you gave it)`; };

// ---------- writing patterns ----------
function write(t, how) {
  const n = scale().length;
  if (t.id === 'kick') t.cells = G.genKick(steps, feel());
  else if (t.id === 'snare') t.cells = G.genSnare(steps, feel());
  else if (t.id === 'hat') t.cells = G.genHat(steps, feel());
  else if (t.id === 'bass') t.cells = G.genBass(steps, feel(), harmony, n);
  else if (t.id === 'chord') t.cells = G.genChords(steps, feel(), harmony);
  else if (how && how.tune) { t.cells = G.leadFromTune(how.tune, steps, stepDur(), keyMidi(60), scale()); t.tuneOf = how.from; }
  else { t.cells = G.genLead(steps, feel(), harmony, n, S.bends); t.tuneOf = null; }
  t.flash = performance.now();
}
function newHarmony() { harmony = G.genHarmony(steps, scale().length); }
function newBeat() {
  if (!bank.length) return;
  newHarmony();
  for (const t of TRACKS) { cast(t); write(t); t.once.clear(); t.restUntil = 0; }
  say('A whole new beat.');
}

// A new sound arrives: give it at least one part, and make sure it is heard
// within a beat, on this pass of the loop.
function integrate(p) {
  if (bank.length === 1) {
    for (const c of p.cuts) setKey(c);
    if (!tempoTouched && p.bpm && p.regularity > 0.9 && p.cuts.length >= 4) setTempo(Math.max(70, Math.min(150, p.bpm)));
    newHarmony();
    for (const t of TRACKS) { cast(t); write(t); }
    say(p.cuts.length > 1 ? `Sound 1 has ${p.cuts.length} notes in it. They are now the whole band.` : 'Sound 1 is now the whole band: low for the kick, high for the hat.');
    if (!playing) play();
    return;
  }
  for (const c of p.cuts) setKey(c);
  const got = [];
  const give = (t, how) => { cast(t, p.cuts); if (how) write(t, how); soon(t); got.push(t.name.toLowerCase()); };
  // the drum it suits best: where one of its notes beats the sound playing that part now
  const fits = [T.kick, T.snare, T.hat].filter((t) => ranked(t.id, [...p.cuts, ...t.sounds])[0].phrase === p);
  const pitched = p.cuts.filter((c) => c.pitch != null);
  if (fits.length || !pitched.length) give(fits.length ? any(fits) : any([T.snare, T.hat, T.kick]));
  if (pitched.length) {
    const parts = [T.lead, T.bass, ...(p.cuts.some(chordable) ? [T.chord] : [])].filter(enabled);
    // chords waiting for a sound get the first one that will do
    const want = parts.includes(T.chord) && (!T.chord.sounds.length || chance(0.4)) ? T.chord : parts.length ? any(parts) : null;
    if (want) give(want);
  }
  let extra = '';
  if (p.tune && S.borrow && S.lead) {
    // its tune, sometimes sung by a different sound
    const voices = pool().filter((c) => c.pitch != null && c.phrase !== p);
    if (voices.length && chance(0.6)) { T.lead.sounds = [any(voices)]; extra = ` Its tune went to the melody, sung by ${num(T.lead.sounds[0].phrase)}.`; }
    else { cast(T.lead, p.cuts); extra = ' Its tune went to the melody.'; }
    write(T.lead, { tune: p.tune, from: p });
    soon(T.lead);
  }
  say(`${num(p)[0].toUpperCase() + num(p).slice(1)} is now the ${got.join(' and ')}.${extra}`);
}

// Make sure a track sounds within the next few steps: if nothing is written
// there, drop in a single extra hit.
function soon(t) {
  if (!playing || !enabled(t) || t.mute) return;
  t.restUntil = 0;
  for (let n = nextStep; n < nextStep + 4; n++) if (t.cells[n % steps] || t.once.has(n)) return;
  const n = nextStep + (nextStep % 2), root = G.rootAt(harmony, n % steps);
  t.once.set(n, { v: 0.9, len: 2, deg: root, degs: [root, root + 2, root + 4] });
}

// ---------- changing by itself ----------
const CHANGES = [
  { w: 3, name: 'drums', run() { const t = any([T.kick, T.snare, T.hat]); write(t); return `New ${t.name.toLowerCase()} pattern.`; } },
  { w: 3, name: 'recast', ok: () => pool().length > 2, run() {
    const t = any(TRACKS.filter((x) => enabled(x) && x.sounds.length)), was = t.sounds[0];
    cast(t, pool(), true);
    return t.sounds[0] === was ? null : `T${the(t).slice(1)} now ${num(t.sounds[0].phrase)}.`;
  } },
  { w: 3, name: 'melody', ok: () => S.lead, run() {
    const tunes = bank.filter((p) => p.tune && p !== T.lead.tuneOf);
    if (S.borrow && tunes.length && chance(0.5)) {
      const p = any(tunes), voices = pool().filter((c) => c.pitch != null && c.phrase !== p);
      if (voices.length) T.lead.sounds = [any(voices)];
      write(T.lead, { tune: p.tune, from: p });
      return `The melody borrowed the tune from ${num(p)}, sung by ${num(T.lead.sounds[0].phrase)}.`;
    }
    write(T.lead);
    return 'A new melody.';
  } },
  { w: 2, name: 'chords', ok: () => S.chord || S.bass, run() {
    newHarmony(); write(T.bass); write(T.chord);
    return 'New chords, and a bass line to go with them.';
  } },
  { w: 1, name: 'bass', ok: () => S.bass, run() { write(T.bass); return 'New bass line.'; } },
  { w: 2, name: 'fill', run: fill },
  { w: 1, name: 'rest', ok: () => barCount > 4, run() {
    const t = any(TRACKS.filter((x) => enabled(x) && !x.mute));
    t.restUntil = nextStep + steps - (nextStep % steps) + steps;
    return `T${the(t, false).slice(1)} ${t.id === 'chord' ? 'sit' : 'sits'} out for a bit.`;
  } },
];
function change() {
  if (!bank.length) return;
  const open = CHANGES.filter((c) => !c.ok || c.ok());
  let r = Math.random() * open.reduce((a, c) => a + c.w, 0);
  const c = open.find((x) => (r -= x.w) < 0);
  const msg = c.run();
  if (msg) say(msg);
}
function fill() {
  const loop = nextStep - (nextStep % steps), t = any([T.snare, T.snare, T.lead, T.hat]);
  let base = loop;
  if (nextStep % steps > steps - 7) base += steps; // too late for this pass: end the next one
  for (const [s, cell] of G.genFill(steps)) t.once.set(base + s, { ...cell, cut: any(pool()), deg: any([0, 2, 4, 7]) });
  return 'A fill to end the loop.';
}

// ---------- the scheduler ----------
function play() {
  if (!bank.length) return;
  io.ensure();
  playing = true;
  nextStep = 0; barCount = 0; played.length = 0;
  nextTime = io.ctx.currentTime + 0.08;
  timer = setInterval(pump, 25);
  pump();
  renderTransport();
}
function stop() {
  playing = false;
  clearInterval(timer);
  io.stopAll();
  for (const t of TRACKS) t.once.clear();
  renderTransport();
}
function pump() {
  const ahead = io.ctx.currentTime + 0.12;
  while (nextTime < ahead) {
    const s = nextStep % steps;
    if (s % 16 === 0) onBar();
    const when = nextTime + (s % 2 ? SWING[S.swing] * stepDur() : 0);
    for (const t of TRACKS) {
      const cell = t.once.get(nextStep) || (nextStep >= t.restUntil ? t.cells[s] : null);
      t.once.delete(nextStep);
      if (cell && enabled(t) && !t.mute && t.sounds.length) sound(t, cell, when);
    }
    played.push({ n: nextStep, t: nextTime });
    if (played.length > 64) played.shift();
    nextStep++;
    nextTime += stepDur();
  }
}
function onBar() {
  barCount++;
  const every = EVOLVE_BARS[S.evolve];
  if (every && barCount > 2 && barCount % every === 0) change();
}

// The key note, in the octave nearest to a given pitch.
const keyMidi = (near) => (keyPc == null ? near : near + ((((keyPc - near) % 12) + 18) % 12) - 6);
function sound(t, cell, when) {
  const sd = stepDur();
  if (t.drum) {
    const c = cell.cut || t.sounds[0], rate = 2 ** (t.shift / 12);
    const max = t.id === 'hat' ? 0.09 : t.id === 'kick' ? 0.3 : 0.22;
    io.play({ buffer: c.phrase.buffer, when, offset: c.t, dur: Math.min(c.dur / rate, max), gain: c.gain * cell.v ** 1.6 * (t.id === 'hat' ? 0.5 : 0.9), rate, decay: true });
    return;
  }
  const degs = t.id === 'chord' ? cell.degs : [cell.deg];
  degs.forEach((deg, i) => {
    const c = t.id === 'chord' ? t.sounds[0] : cell.cut || t.sounds[0]; // a chord is always one sound, layered
    // an unpitched sound is treated as if it were the key note
    const own = c.pitch != null ? c.pitch : keyMidi(60);
    let target = keyMidi(own) + G.degToSemis(scale(), deg);
    if (t.id === 'bass') target -= own > 52 ? 12 : 0;
    if (t.id === 'chord') while (target - own > 9) target -= 12; // keep chords close to the sound's own pitch
    const rate = Math.max(0.25, Math.min(4, 2 ** ((target - own) / 12)));
    const from = t.id === 'chord' ? c.held.t : c.t, end = t.id === 'chord' ? c.held.t + c.held.dur : c.t + c.dur;
    io.play({
      buffer: c.phrase.buffer, when, offset: from, rate,
      dur: Math.min((end - from) / rate, cell.len * sd * (t.id === 'chord' ? 1.6 : 1.05)),
      gain: c.gain * cell.v ** 1.6 * (t.id === 'chord' ? 0.4 : t.id === 'bass' ? 0.9 : 0.75),
      scoop: S.bends ? cell.scoop : 0, fall: S.bends ? cell.fall : 0,
    });
  });
}
function setTempo(bpm) {
  S.bpm = Math.max(50, Math.min(180, Math.round(bpm)));
  save();
  $('tempo').value = S.bpm;
  $('tempoOut').textContent = S.bpm;
}

// ---------- the microphone ----------
function onChunk(chunk, t) {
  levelDb = rmsDb(chunk);
  seg.feed(chunk, levelDb, t);
}
function onPhrase(samples) {
  const p = makePhrase(samples, io.sr, io.ctx);
  bank.push(p);
  if (bank.length > 24) remove(bank.find((x) => x !== p && !TRACKS.some((t) => t.sounds.some((c) => c.phrase === x))) || bank[0], true);
  integrate(p);
  renderBank();
  $('hero').hidden = true;
}
async function listen(on) {
  if (on) {
    io.ensure();
    try { await io.openMic(); } catch (err) { say('Could not open the microphone: ' + err.message); return; }
    if (!seg) seg = new Segmenter(io.sr, () => ({ threshold: S.threshold, pause: 0.3, minDur: 0.06, minLoud: 6 }), onPhrase);
  } else { io.closeMic(); if (seg) seg.reset(); levelDb = -100; }
  listening = on;
  renderTransport();
}
function remove(p, quiet) {
  bank.splice(bank.indexOf(p), 1);
  if (selected === p) selected = null;
  if (!bank.length) { stop(); for (const t of TRACKS) { t.sounds = []; t.cells = []; } keyPc = null; renderKey(); $('hero').hidden = false; }
  else for (const t of TRACKS) if (t.sounds.some((c) => c.phrase === p)) { t.sounds = []; cast(t); }
  if (!quiet) renderBank();
}

// ---------- the bank on screen ----------
function chipWave(p) {
  const c = el('canvas'), w = 84, h = 34, dpr = Math.min(2, devicePixelRatio || 1);
  c.width = w * dpr; c.height = h * dpr; c.style.width = w + 'px'; c.style.height = h + 'px';
  const g = c.getContext('2d');
  g.scale(dpr, dpr);
  const bw = w / p.bars.length;
  p.bars.forEach((b, i) => {
    const bh = Math.max(2, b.a * (h - 4));
    g.fillStyle = b.m != null ? pitchColor(b.m + 12) : '#8E97A8';
    g.fillRect(i * bw, (h - bh) / 2, Math.max(1, bw - 0.5), bh);
  });
  g.fillStyle = 'rgba(255,255,255,0.75)'; // where it was cut into notes
  for (const cut of p.cuts.slice(1)) g.fillRect((cut.t / p.duration) * w, 0, 1, h);
  return c;
}
const hue = (p, l = 64) => `hsl(${p.hue} 72% ${l}%)`;
function renderBank() {
  $('bankEmpty').hidden = bank.length > 0;
  $('bank').replaceChildren(...bank.map((p) => {
    const b = el('button', 'chip' + (p === selected ? ' on' : ''));
    b.style.setProperty('--hue', hue(p));
    b.append(el('b', '', p.id), p.wave || (p.wave = chipWave(p)));
    b.setAttribute('aria-label', `Sound ${p.id}, ${p.duration.toFixed(1)} seconds, ${p.cuts.length} notes`);
    b.setAttribute('aria-pressed', p === selected);
    b.onclick = () => { selected = selected === p ? null : p; if (selected) audition(p); renderBank(); };
    return b;
  }));
  $('bank').scrollLeft = selected ? $('bank').scrollLeft : $('bank').scrollWidth;
  const p = selected;
  $('picked').hidden = !p;
  if (!p) return;
  const pitches = [...new Set(p.cuts.filter((c) => c.pitch != null).map((c) => noteName(c.pitch)))];
  $('pickedInfo').textContent = `Sound ${p.id}: ${p.duration.toFixed(1)} s, ${p.cuts.length} note${p.cuts.length === 1 ? '' : 's'}` + (pitches.length ? `, ${pitches.slice(0, 5).join(' ')}` : ', no clear pitch') + (p.tune ? ', has a tune' : '');
  $('roles').replaceChildren(...TRACKS.map((t) => {
    const on = t.sounds.some((c) => c.phrase === p), b = el('button', on ? 'on' : '', t.name);
    b.setAttribute('aria-pressed', on);
    if (t.id === 'chord' && !p.cuts.some(chordable)) { b.disabled = true; b.title = 'Chords need a steady held note'; }
    b.onclick = () => { cast(t, p.cuts); soon(t); say(`You made sound ${p.id} the ${t.name.toLowerCase()}.`); renderBank(); };
    return b;
  }));
}
function audition(p) {
  io.ensure();
  io.play({ buffer: p.buffer, when: io.ctx.currentTime + 0.02, dur: p.duration, gain: Math.min(3, 0.45 / Math.max(0.05, ...p.cuts.map((c) => c.peak))) });
}

// ---------- the grid ----------
// Drawn on a canvas every frame. Columns are sixteenth notes; a cell's colour
// is the sound it plays, its height (drums) or opacity is how loud, and in
// the bass, chord and melody rows its height on the row is its pitch.
const grid = $('grid'), g2 = grid.getContext('2d');
const LABEL = 62, DICE = 34, GAP = 5;
let layout = null;
function measure() {
  const w = grid.clientWidth, dpr = Math.min(2, devicePixelRatio || 1);
  let y = 0;
  const rows = TRACKS.map((t) => { const r = { t, y, h: t.h }; y += t.h + GAP; return r; });
  const h = y - GAP;
  if (grid.width !== Math.round(w * dpr) || grid.height !== Math.round(h * dpr)) { grid.width = Math.round(w * dpr); grid.height = Math.round(h * dpr); grid.style.height = h + 'px'; }
  layout = { w, h, dpr, rows, x0: LABEL, cw: (w - LABEL - DICE) / steps };
}
function draw() {
  measure();
  const { w, rows, x0, cw, dpr } = layout, g = g2, now = performance.now();
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, layout.h);
  let col = -1, abs = -1;
  if (playing) { const t = io.ctx.currentTime; for (const p of played) if (p.t <= t) { col = p.n % steps; abs = p.n; } }
  g.textBaseline = 'middle';
  for (const { t, y, h } of rows) {
    const off = !enabled(t) || t.mute, resting = abs >= 0 && abs < t.restUntil;
    g.globalAlpha = off ? 0.35 : 1;
    for (let s = 0; s < steps; s++) {
      g.fillStyle = s === col ? '#3A4254' : s % 8 < 4 ? '#1C212B' : '#232936';
      g.fillRect(x0 + s * cw + (s % 16 === 0 && s ? 2 : 0.5), y, cw - (s % 16 === 0 && s ? 2.5 : 1), h);
    }
    // label: name, and the colour of the sound it plays
    g.font = '600 12px Inter, system-ui, sans-serif';
    g.fillStyle = now - t.flash < 1200 ? '#FFD479' : '#C9D0DD';
    g.textAlign = 'left';
    g.fillText(t.name, 0, y + h / 2 - 6);
    t.sounds.forEach((c, i) => { g.fillStyle = hue(c.phrase); g.fillRect(i * 13, y + h / 2 + 4, 10, 6); });
    g.fillStyle = '#8E97A8'; g.font = '11px Inter, system-ui, sans-serif';
    if (off) g.fillText('off', t.sounds.length * 13 + 2, y + h / 2 + 7);
    else if (!t.sounds.length && bank.length) { g.fillText('hold a', 0, y + h / 2 + 8); g.fillText('note', 0, y + h / 2 + 20); }
    g.globalAlpha = off || !t.sounds.length ? 0.25 : resting ? 0.4 : 1;
    // cells
    const all = t.cells.map((c, s) => [s, c]).filter((x) => x[1]);
    for (const [n, c] of t.once) if (n >= abs && n - (abs - col) < steps && n - (abs - col) >= 0) all.push([n % steps, c, true]);
    let lo = 0, hi = 4;
    if (!t.drum) for (const [, c] of all) for (const d of c.degs || [c.deg]) { lo = Math.min(lo, d); hi = Math.max(hi, d); }
    for (const [s, c, once] of all) {
      const x = x0 + s * cw + 1.5, lit = s === col && !off;
      const colour = (cut) => (lit ? '#FFFFFF' : cut ? hue(cut.phrase) : '#8E97A8');
      if (t.drum) {
        const bh = Math.max(3, c.v * (h - 4));
        g.fillStyle = colour(c.cut || t.sounds[0]);
        g.fillRect(x, y + h - 2 - bh, Math.max(2, cw - 3), bh);
      } else {
        (c.degs || [c.deg]).forEach((d, i) => {
          const cy = y + h - 5 - ((d - lo) / Math.max(1, hi - lo)) * (h - 10);
          g.globalAlpha = (off ? 0.25 : resting ? 0.4 : 1) * (0.35 + 0.65 * c.v);
          g.fillStyle = colour(c.cut || t.sounds[i % Math.max(1, t.sounds.length)]);
          g.fillRect(x, cy - 3, Math.max(3, Math.min(c.len, steps - s) * cw - 3), 6);
          if (c.scoop || c.fall) { g.fillStyle = '#FFD479'; g.fillRect(c.scoop ? x : x + c.len * cw - 6, cy - 5, 3, 3); } // a bend
        });
        g.globalAlpha = off ? 0.25 : resting ? 0.4 : 1;
      }
      if (once) { g.strokeStyle = '#FFD479'; g.lineWidth = 1; g.strokeRect(x - 1, y + 1, Math.max(4, cw - 1), h - 2); } // a one-off hit
    }
    // re-roll button
    g.globalAlpha = 1;
    g.strokeStyle = '#3A4254'; g.lineWidth = 1;
    g.strokeRect(w - DICE + 6.5, y + h / 2 - 10.5, 21, 21);
    g.fillStyle = '#C9D0DD';
    for (const [dx, dy] of [[-5, -5], [5, 5], [0, 0], [5, -5], [-5, 5]]) g.fillRect(w - DICE + 17 + dx - 1.5, y + h / 2 + dy - 1.5, 3, 3);
  }
}
grid.addEventListener('click', (e) => {
  if (!layout) return;
  const r = grid.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  const row = layout.rows.find((q) => y >= q.y - GAP / 2 && y < q.y + q.h + GAP / 2);
  if (!row || !bank.length) return;
  const t = row.t;
  if (x < LABEL) {
    if (t.drum) t.mute = !t.mute; else { S[t.id] = !S[t.id]; save(); renderControls(); }
  } else if (x > layout.w - DICE) {
    cast(t, pool(), true); write(t); soon(t);
    say(t.sounds.length ? `You re-rolled the ${t.name.toLowerCase()}: now ${num(t.sounds[0].phrase)}, with a new pattern.` : NO_CHORD);
    renderBank();
  } else {
    const s = Math.max(0, Math.min(steps - 1, Math.floor((x - layout.x0) / layout.cw)));
    // on the pitched rows a note covers several steps: tapping anywhere on it removes it
    let at = s;
    if (!t.drum) for (let k = s; k >= Math.max(0, s - 5); k--) if (t.cells[k] && k + t.cells[k].len > s) { at = k; break; }
    if (t.cells[at]) t.cells[at] = null;
    else { const root = G.rootAt(harmony, s); t.cells[s] = { v: 0.9, len: t.drum ? 1 : 2, deg: root, degs: [root, root + 2, root + 4] }; }
  }
});

// ---------- controls ----------
function renderControls() {
  $('choices').replaceChildren(...CHOICES.map((c) => {
    const row = el('div', 'choice'), group = el('div', 'seg');
    row.append(el('span', 'lab', c.label), group);
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', c.label);
    c.opts.forEach((name, i) => {
      const b = el('button', S[c.key] === i ? 'on' : '', name);
      b.setAttribute('aria-pressed', S[c.key] === i);
      b.onclick = () => {
        S[c.key] = i; save();
        if (c.key === 'bars') resize();
        if (c.redo && bank.length) { for (const t of TRACKS) write(t); say(`${c.label}: ${name.toLowerCase()}. Patterns rewritten.`); }
        renderControls();
      };
      group.append(b);
    });
    return row;
  }));
  $('switches').replaceChildren(...SWITCHES.map((s) => {
    const b = el('button', 'switch' + (S[s.key] ? ' on' : ''), s.label);
    b.setAttribute('aria-pressed', S[s.key]);
    b.onclick = () => {
      S[s.key] = !S[s.key]; save();
      if (s.key === 'bends' && S.bends && bank.length) write(T.lead);
      if (T[s.key] && S[s.key]) soon(T[s.key]);
      renderControls();
    };
    return b;
  }));
}
function resize() {
  const was = steps;
  steps = 16 * (S.bars + 1);
  if (was === steps || !bank.length) return;
  for (const t of TRACKS) { t.cells = steps > was ? [...t.cells, ...t.cells.map((c) => c && { ...c })] : t.cells.slice(0, steps); t.once.clear(); }
  harmony = { ...harmony, seg: steps / harmony.prog.length };
  nextStep = nextStep % steps; // keep the playhead where it is in the bar
}
function renderTransport() {
  $('play').textContent = playing ? 'Stop' : 'Play';
  $('play').classList.toggle('on', playing);
  $('play').disabled = !bank.length;
  $('mic').classList.toggle('on', listening);
  $('mic').setAttribute('aria-pressed', listening);
  $('micLabel').textContent = listening ? 'Listening' : 'Mic is off';
  $('heroStart').hidden = listening;
  $('heroWait').hidden = !listening;
}
function buildUI() {
  $('heroStart').onclick = () => listen(true);
  $('mic').onclick = () => listen(!listening);
  $('play').onclick = () => (playing ? stop() : play());
  $('threshold').value = S.threshold;
  $('threshold').oninput = (e) => { S.threshold = +e.target.value; save(); };
  $('tempo').oninput = (e) => { tempoTouched = true; setTempo(+e.target.value); };
  $('slower').onclick = () => { tempoTouched = true; setTempo(S.bpm - 4); };
  $('faster').onclick = () => { tempoTouched = true; setTempo(S.bpm + 4); };
  setTempo(S.bpm);
  $('newBeat').onclick = newBeat;
  $('change').onclick = change;
  $('fill').onclick = () => { if (bank.length && playing) say(fill()); };
  $('clear').onclick = () => { if (confirm('Throw away every sound and the loop?')) { while (bank.length) remove(bank[0], true); renderBank(); $('news').replaceChildren(); } };
  $('pickedPlay').onclick = () => selected && audition(selected);
  $('pickedDelete').onclick = () => { if (selected) { say(`Sound ${selected.id} thrown away.`); remove(selected); } };
  renderControls(); renderTransport(); renderBank(); renderKey();
}
function frame() {
  requestAnimationFrame(frame);
  $('level').style.width = Math.max(0, Math.min(1, (levelDb + 70) / 60)) * 100 + '%';
  $('level').classList.toggle('loud', levelDb > S.threshold);
  $('mic').classList.toggle('hearing', !!seg && seg.active);
  draw();
}
buildUI();
frame();
window.looper = { bank, S, TRACKS, io, change, get steps() { return steps; }, get harmony() { return harmony; } }; // for poking at from the console
