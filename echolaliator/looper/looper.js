// Echolaliator, looper version. The sounds you record go into the bank, get
// cut into notes, and are worked into a loop that never stops.
//
// The loop is six tracks of sixteenth-note cells (see pattern.js). The
// scheduler reads the cells a moment before each step sounds, so anything
// written ahead of the playhead is heard on this pass, not the next.
import { createAudioIO } from '../shared/audio-io.js';
import { Segmenter, rmsDb } from '../shared/segmenter.js';
import { makePhrase, pitchColor, resetIds, claim } from '../shared/phrase.js';
import { noteName, NOTE_NAMES } from '../analysis.js';
import * as G from './pattern.js';
import { createFx } from './fx.js';
import { createOrbit } from './orbit.js';

const $ = (id) => document.getElementById(id);
// An old copy of the page with this newer script (see the note in index.html): load the page again, once.
if (!$('rec') && !sessionStorage.getItem('looper-reloaded')) { sessionStorage.setItem('looper-reloaded', '1'); location.reload(); }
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
  { key: 'density', label: 'How busy', opts: ['Bare', 'Sparser', 'Sparse', 'Medium', 'Busy'], redo: true },
  { key: 'dynamics', label: 'Loud and soft', opts: ['Flat', 'Accents', 'Funky'], redo: true },
  { key: 'swing', label: 'Swing', opts: ['Off', 'Light', 'Heavy'] },
  { key: 'evolve', label: 'Changes by itself', opts: ['Never', 'Slowly', 'Often', 'Constantly'] },
  { key: 'events', label: 'Events by itself', opts: ['Never', 'Sometimes', 'Often'] },
  { key: 'styles', label: 'Style changes by itself', opts: ['Never', 'Sometimes', 'Often'] },
  { key: 'fills', label: 'Big fill', opts: ['When I ask', 'Every 4 loops', 'Every 2 loops'] },
  { key: 'gaps', label: 'Gap for you', opts: ['When I ask', 'Every 8 loops', 'Every 4 loops', 'Every 2 loops'] },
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
const DEFAULTS = { bpm: 100, density: 2, dynamics: 2, swing: 0, evolve: 2, events: 1, styles: 1, fills: 2, gaps: 2, scale: 0, bars: 1, bass: true, chord: true, lead: true, bends: true, borrow: true };
// A chord is one sound layered at several pitches, so that sound has to have
// a held note in it: a fifth of a second or more, mostly pitched, not
// wandering far. Whatever comes just before and after the held part is
// played too, so chords can be a little strange.
const chordable = (c) => !!c.held && c.held.dur >= 0.2 && c.held.solid >= 0.7 && c.held.wobble <= 0.6;
// The bank on the front panel (orbit.js). A test has nothing to watch, so nothing moves there.
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
const orbit = createOrbit($('orbit'), { colour: pitchColor, still: () => !!window.LOOPER_HARNESS || calm.matches });
// Settings are not kept: every visit starts from the defaults.
const S = { ...DEFAULTS };
try { localStorage.removeItem('echolaliator-looper-v1'); } catch {} // what earlier versions saved
const SWING = [0, 0.16, 0.33]; // how late the off sixteenths are, in steps
const EVOLVE_BARS = [0, 8, 2, 1]; // bars between changes
const EVENT_REST = [0, 4, 2]; // bars with no event after one ends
const EVENT_ODDS = [0, 0.35, 0.7]; // after that, the chance of one starting on each bar
const FILL_LOOPS = [0, 4, 2];
const STYLE_BARS = [0, 40, 16]; // bars in a style before it may move on by itself

// ---------- styles ----------
// A style is a tempo, a set of pattern writers (STYLE_GEN in pattern.js; Electro uses the plain
// ones), and how each part is treated:
//   echo, verb   how much of it goes to the echo and the hall
//   sus          a note longer than its piece of recording goes round the held part of it
//   att, rel     it fades in and out this slowly
//   lp           it is played through a low-pass filter at this frequency
//   shape        its long notes swell, open and close (see SHAPES)
//   thick        it is doubled or tripled, detuned and an octave down
//   drive        it goes through the distortion
// `echo` sets the delay: its time in steps, how much comes round again, how loud, how far its time wanders.
// `w` weights the events it chooses by itself (0: never).
const STYLES = [
  { id: 'electro', label: 'Electro', bpm: 100, echo: { steps: 3, feedback: 0.3, level: 0.5 }, fx: {} },
  { id: 'dubstep', label: 'Dubstep', bpm: 140, echo: { steps: 3, feedback: 0.35, level: 0.5 }, w: { drop: 6, solo: 0.5 },
    fx: { bass: { sus: true, thick: 3, drive: true, gain: 0.8 }, lead: { echo: 0.25 }, chord: { echo: 0.3 }, snare: { echo: 0.12 } } },
  { id: 'dub', label: 'Dub', bpm: 76, swing: 0.33, echo: { steps: 3, feedback: 0.62, level: 0.9, wobble: 0.006, late: 0.985 }, w: { dropout: 2, sample: 2, drop: 0, wild: 0.3 },
    fx: { bass: { lp: 420, thick: 2, gain: 1.15 }, lead: { echo: 0.8 }, chord: { echo: 0.2 }, snare: { echo: 0.3 } } },
  { id: 'ambient', label: 'Ambient', bpm: 72, echo: { steps: 6, feedback: 0.5, level: 0.6 }, fills: false, w: { drop: 0, wild: 0, fill: 0 },
    fx: { bass: { sus: true, shape: true, att: 0.3, rel: 0.6, lp: 500, gain: 0.85 }, chord: { sus: true, shape: true, att: 0.45, rel: 1.4, verb: 0.6, gain: 0.85 }, lead: { sus: true, shape: true, att: 0.06, rel: 0.6, verb: 0.5, echo: 0.35, gain: 0.95 }, hat: { verb: 0.4, gain: 0.7 }, snare: { verb: 0.5 }, kick: { verb: 0.2 } } },
  { id: 'minimal', label: 'Minimal', bpm: 132, echo: { steps: 3, feedback: 0.3, level: 0.4 }, fills: false, w: { wild: 0, drop: 0.5 },
    fx: { lead: { echo: 0.3 }, chord: { echo: 0.12 } } },
];
let STYLE = STYLES[0], nextStyle = null, styleLoops = 0, homeBpm = DEFAULTS.bpm;
let fx = null;
const FX = () => fx || (fx = createFx(io.ctx, io.master));
const GAP_LOOPS = [0, 8, 4, 2];

// ---------- state ----------
const bank = [];
const TRACKS = [
  { id: 'kick', name: 'Kick', drum: true, h: 26 }, { id: 'snare', name: 'Snare', drum: true, h: 26 }, { id: 'hat', name: 'Hat', drum: true, h: 26 },
  { id: 'bass', name: 'Bass', h: 34 }, { id: 'chord', name: 'Chords', h: 42 }, { id: 'lead', name: 'Melody', h: 58 },
].map((t) => ({ ...t, sounds: [], cells: [], once: new Map(), mute: false, shift: 0, flash: 0 }));
const T = Object.fromEntries(TRACKS.map((t) => [t.id, t]));
let steps = 16 * (S.bars + 1), harmony = null, keyPc = null, tempoTouched = false;
let playing = false, listening = false, nextStep = 0, nextTime = 0, barCount = 0, timer = null;
const played = []; // { n, t }: which step sounds when, for drawing the playhead
let seg = null, levelDb = -100, selected = null;

// A test can hand in its own audio context (see test/harness.html); then nothing runs on a timer and the test steps the loop itself.
const HARNESS = window.LOOPER_HARNESS || null;
const io = createAudioIO({ onChunk, ctx: HARNESS && HARNESS.ctx });
const scale = () => G.SCALES[Object.keys(G.SCALES)[S.scale]];
// The patterns are written at three levels of busy; the two sparsest settings
// are the sparse pattern with most of its notes taken out again.
const feel = () => ({ density: Math.max(0, S.density - 2), dynamics: S.dynamics });
const KEEP = { kick: [2, 1], snare: [2, 1], hat: [2, 1], bass: [1, 1], chord: [1, 1], lead: [2, 1] }; // notes left in each bar: Sparser, Bare
function spare(t) {
  const level = 2 - S.density;
  if (level < 1) return;
  const want = (c, b) => c.v + (t.id === 'snare' ? (b === 12 ? 1 : b === 4 ? 0.5 : 0) : (b === 0 ? 1 : b % 4 === 0 ? 0.2 : 0));
  for (let bar = 0; bar < steps; bar += 16) {
    const hits = [...Array(16).keys()].filter((b) => t.cells[bar + b]).sort((x, y) => want(t.cells[bar + y], y) - want(t.cells[bar + x], x));
    // at the barest, bass, chords and melody play in the first bar only
    const keep = level === 2 && bar > 0 && ['bass', 'chord', 'lead'].includes(t.id) ? 0 : KEEP[t.id][level - 1];
    for (const b of hits.slice(keep)) t.cells[bar + b] = null;
    if (t.id === 'bass' || t.id === 'chord') for (const b of hits.slice(0, keep)) t.cells[bar + b].len = Math.max(t.cells[bar + b].len, 6); // what is left is held
  }
}
const stepDur = () => 60 / S.bpm / 4;
const pool = () => bank.flatMap((p) => p.cuts);
const enabled = (t) => t.drum || S[t.id];
const live = (t) => enabled(t) && !t.mute && t.sounds.length > 0; // can be heard

// ---------- the news line: what it just did ----------
let lastSaid = ''; // the newest line of news, shown on the front panel
function say(text) {
  const li = el('li', '', text);
  lastSaid = text;
  $('news').prepend(li);
  while ($('news').children.length > 3) $('news').lastChild.remove();
}
const num = (p) => 'sound ' + p.id;
const NO_CHORD = 'No chords yet: they need a sound with a note in it held for a fifth of a second or more.';
const the = (t, verb = true) => `the ${t.name.toLowerCase()}${verb ? (t.id === 'chord' ? ' are' : ' is') : ''}`;

// ---------- casting: which sound plays which part ----------
// Ranked best first for a role. Kick wants the darkest attack, hat the
// brightest, snare the noisiest; bass, chords and melody want a clear pitch.
function ranked(role, cuts) {
  // a drum should start with an attack and not be one of the faint pieces of its recording
  const weak = (c) => (c.hit === false ? 1 : 0) + (c.peak < 0.25 * (c.phrase.peak || c.peak) ? 1 : 0);
  const score = {
    kick: (c) => c.centroid + 4000 * weak(c),
    hat: (c) => -c.centroid + 4000 * weak(c),
    snare: (c) => -c.flat + weak(c),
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
  voice(t, any(top), top);
}
// Give a part its sound, plus more pieces to vary it with (three for a drum, seven otherwise):
//   drums    the next best for the part; they play the quiet hits
//   bass, melody   other pitched pieces of the same recording (each note is
//            played by the piece nearest it in pitch), or, for a recording
//            with no clear pitch, its other pieces, taken in turn
function voice(t, main, top = []) {
  let more = [];
  if (t.drum) more = top.filter((c) => c !== main);
  else if (t.id !== 'chord') more = main.phrase.cuts.filter((c) => c !== main && c.dur >= 0.06 && (c.pitch != null) === (main.pitch != null));
  t.sounds = [main, ...more.map((c) => [Math.random(), c]).sort((a, b) => a[0] - b[0]).slice(0, t.drum ? 3 : 7).map((x) => x[1])];
  t.flash = performance.now();
  tuneDrums();
}
// With few sounds to go round, the same one has to be kick, snare and hat:
// then the kick plays it low and the hat plays it high.
function tuneDrums() {
  const k = T.kick.sounds[0], s = T.snare.sounds[0], h = T.hat.sounds[0];
  T.kick.shift = k && (k === s || k === h || k.phrase === (s && s.phrase)) ? -12 : 0;
  if (k) { // a kick has to be low: a high note comes down by octaves, a bright noise by as much as brings it under about 900 Hz
    const byPitch = k.pitch != null && k.pitch > 48 ? -12 * Math.ceil((k.pitch - 48) / 12) : 0;
    const byTone = -12 * Math.log2(Math.max(1, k.centroid / 900));
    T.kick.shift = Math.max(-24, Math.round(Math.min(T.kick.shift, byPitch, byTone)));
  }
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
  const own = G.STYLE_GEN[STYLE.id];
  if (own && !(how && how.tune)) { t.cells = own[t.id](steps, feel(), harmony, n, S.bends); if (t.id === 'lead') t.tuneOf = null; }
  else if (t.id === 'kick') t.cells = G.genKick(steps, feel());
  else if (t.id === 'snare') t.cells = G.genSnare(steps, feel());
  else if (t.id === 'hat') t.cells = G.genHat(steps, feel());
  else if (t.id === 'bass') t.cells = G.genBass(steps, feel(), harmony, n);
  else if (t.id === 'chord') t.cells = G.genChords(steps, feel(), harmony, n);
  else if (how && how.tune) { t.cells = G.leadFromTune(how.tune, steps, stepDur(), keyMidi(60), scale()); t.tuneOf = how.from; }
  else {
    t.cells = G.genLead(steps, feel(), harmony, n, S.bends); t.tuneOf = null;
  }
  if (!(how && how.tune)) spare(t);
  t.flash = performance.now();
}
function newHarmony() { harmony = G.genHarmony(steps, scale().length); }
function newBeat() {
  if (!bank.length) return;
  cancel();
  newHarmony();
  for (const t of TRACKS) { cast(t); write(t); t.once.clear(); }
  say('A whole new beat.');
}

// A new sound arrives: give it at least one part, and make sure it is heard
// within a beat, on this pass of the loop.
function integrate(p, again = false) {
  if (ev && ev.late && !again) ev.late.push(p); // in a bridge: it is given a part again when the bridge ends
  if (bank.length === 1 && !again) {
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
    if (voices.length && chance(0.6)) { voice(T.lead, any(voices)); extra = ` Its tune went to the melody, sung by ${num(T.lead.sounds[0].phrase)}.`; }
    else { cast(T.lead, p.cuts); extra = ' Its tune went to the melody.'; }
    write(T.lead, { tune: p.tune, from: p });
    soon(T.lead);
  }
  if (!again) say(`${num(p)[0].toUpperCase() + num(p).slice(1)} is now the ${got.join(' and ')}.${extra}`);
}

// Make sure a track sounds within the next few steps: if nothing is written
// there, drop in a single extra hit.
function soon(t) {
  if (!playing || !enabled(t) || t.mute) return;
  if (ev && ev.join) ev.off.delete(t.id); // a part that was sitting out comes straight back
  const quiet = ev && ev.off.has(t.id);
  for (let n = nextStep; n < nextStep + 4; n++) if ((!quiet && t.cells[n % steps]) || t.once.has(n)) return;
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
      if (voices.length) voice(T.lead, any(voices));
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
  { w: 2, name: 'voicing', ok: () => S.chord && T.chord.sounds.length > 0, run() { write(T.chord); return 'The chords are voiced a new way, in a new rhythm.'; } },
  { w: 1, name: 'bass', ok: () => S.bass, run() { write(T.bass); return 'New bass line.'; } },
];
// In the minimal style what changes is the figure: it gains or loses a note, or slips a step against everything else.
const slip = (t) => { t.cells = [t.cells[steps - 1], ...t.cells.slice(0, steps - 1)]; t.flash = performance.now(); };
const MINIMAL = [
  { w: 4, name: 'add', ok: () => live(T.lead) && T.lead.cells.filter(Boolean).length < steps * 0.8, run() {
    const c = T.lead.cells, gaps = c.map((x, i) => i).filter((i) => !c[i] && (c[(i + 1) % steps] || c[(i + steps - 1) % steps]));
    if (!gaps.length) return null;
    const i = any(gaps), by = c[(i + steps - 1) % steps] || c[(i + 1) % steps];
    c[i] = { v: 0.5, len: 1, deg: by.deg + any([-2, -1, 1, 2]) };
    T.lead.flash = performance.now();
    return 'The melody gained a note.';
  } },
  { w: 1, name: 'lose', ok: () => T.lead.cells.filter(Boolean).length > steps * 0.5, run() { const c = T.lead.cells, at = c.map((x, i) => i).filter((i) => c[i] && i % 4); if (!at.length) return null; c[any(at)] = null; return 'The melody lost a note.'; } },
  { w: 3, name: 'slip', ok: () => live(T.lead), run() { slip(T.lead); return 'The melody slipped a step later against the rest.'; } },
  { w: 2, name: 'slip drum', run() { const t = any([T.snare, T.kick]); slip(t); return `T${the(t, false).slice(1)} slipped a step later.`; } },
  { w: 1, name: 'voicing', ok: () => live(T.chord), run() { write(T.chord); return 'The chords are voiced a new way.'; } },
];
function change() {
  if (!bank.length) return;
  const open = (STYLE.id === 'minimal' ? MINIMAL : CHANGES).filter((c) => !c.ok || c.ok());
  let r = Math.random() * open.reduce((a, c) => a + c.w, 0);
  const c = open.find((x) => (r -= x.w) < 0);
  const msg = c.run();
  if (msg) say(msg);
}
// ---------- events: breakdown, drop-out, bridge, big fill, solo break, stop-time ----------
// One event runs at a time. It is a list of things to do at given steps
// (`acts`, which the scheduler runs as it reaches them) and a set of parts
// whose written pattern is silent meanwhile (`off`). Notes an event adds go
// into a track's `once`, which always sounds. An event ends when it has no
// acts left.
let ev = null, planned = null, loopCount = 0, idle = 0, lastEvent = '', lastChange = 0;
// Parts change only as a loop starts, never in the middle of one: anything
// that recasts or rewrites a part while it plays waits here for the next loop.
const queue = [];
const later = (fn) => { if (playing) queue.push(fn); else fn(); };
const history = []; // loops as they were, for the bridge to go back to
const ALL = () => new Set(TRACKS.map((t) => t.id));
const nextLoop = () => Math.ceil(nextStep / steps) * steps; // the next step a loop starts on (maybe this one)
// One you ask for starts at once; one it chooses itself starts with a loop. Either way it ends as a loop ends.
const startAt = (asked) => (asked ? nextStep : nextLoop());
const listed = (ts) => ts.map((t) => the(t, false)).join(' and ');
const cap = (text) => text[0].toUpperCase() + text.slice(1);
const mix = (a) => a.map((x) => [Math.random(), x]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);

function begin(e) {
  cancel();
  ev = { off: new Set(), acts: [], cutAt: 0, ...e };
  if (!e.minor) lastEvent = e.name;
}
function at(step, run) {
  ev.acts.push({ at: step, run });
  ev.acts.sort((a, b) => a.at - b.at);
}
function runActs() {
  while (ev && ev.acts.length && ev.acts[0].at <= nextStep) {
    const e = ev;
    e.acts.shift().run(e);
    if (ev === e && !e.acts.length) { ev = null; if (!e.minor) idle = 0; }
  }
}
// Stop an event part-way: take back the notes it added and anything it swapped.
function cancel() {
  if (!ev) return;
  const e = ev;
  ev = null;
  for (const t of TRACKS) for (const [n, c] of t.once) if (c.ev) t.once.delete(n);
  if (e.undo) e.undo();
}

// Down to one or two parts for a couple of loops, then one part back per loop.
function breakdown(asked, only = null) {
  const act = TRACKS.filter(live);
  if (act.length < (asked ? 2 : 3)) return 'A breakdown needs more parts playing.';
  const bases = [['kick'], ['kick'], ['kick'], ['kick', 'snare'], ['kick', 'snare'], ['kick', 'hat'], ['kick', 'bass'], ['bass'], ['hat', 'bass'], ['snare', 'hat'], ['chord'], ['hat', 'lead']]
    .map((ids) => ids.map((id) => T[id])).filter((b) => b.every(live) && b.length < act.length);
  const kept = only && only.filter(live);
  const base = kept && kept.length && kept.length < act.length ? kept : bases.length ? any(bases) : [any(act)];
  const rest = act.filter((t) => !base.includes(t)).map((t, i) => [i + Math.random() * 2.5, t]).sort((a, b) => a[0] - b[0]).map((x) => x[1]); // roughly drums first
  const hold = steps === 16 ? any([2, 2, 4]) : 2, B = startAt(asked), L = nextLoop();
  begin({ name: 'breakdown', join: true });
  at(B, (e) => {
    e.off = new Set(TRACKS.filter((t) => !base.includes(t)).map((t) => t.id));
    say(`Breakdown: only ${listed(base)} for ${hold} loops, then one part comes back each loop.`);
  });
  const back = (e) => {
    const waiting = rest.filter((t) => e.off.has(t.id) && live(t));
    if (waiting.length > 1) {
      e.off.delete(waiting[0].id);
      waiting[0].flash = performance.now();
      say(`Back in: ${the(waiting[0], false)}.`);
      at(nextStep + steps, back);
    } else say(waiting.length ? `Back in: ${the(waiting[0], false)}. Everyone is playing again.` : 'Everyone is playing again.');
  };
  at(L + hold * steps, back);
}

// One or two parts sit out for a few loops.
function dropout(asked) {
  const act = TRACKS.filter(live);
  if (act.length < (asked ? 2 : 3)) return 'Dropping a part out needs more parts playing.';
  const out = mix(act).slice(0, act.length >= 5 ? any([1, 2, 2]) : 1);
  const loops = any(steps === 16 ? [2, 2, 3, 4] : [2, 2, 3]), B = startAt(asked), L = nextLoop(), s = out.length === 1 && out[0].id !== 'chord';
  begin({ name: 'dropout', join: true });
  at(B, (e) => { e.off = new Set(out.map((t) => t.id)); say(`${cap(listed(out))} drop${s ? 's' : ''} out for ${loops} loops.`); });
  at(L + loops * steps, (e) => { const still = out.filter((t) => e.off.has(t.id)); if (still.length) say(`${cap(listed(still))} ${s ? 'is' : 'are'} back.`); });
}

// The loop as it is now, to come back to.
function snap() {
  return { at: loopCount, harmony, tracks: TRACKS.map((t) => ({ sounds: [...t.sounds], cells: t.cells.map((c) => c && { ...c }), tuneOf: t.tuneOf })) };
}
const signature = () => JSON.stringify(TRACKS.map((t) => [t.sounds.map((c) => c.phrase.id + '.' + c.index), t.cells]));
function restore(sn) {
  harmony = sn.harmony;
  TRACKS.forEach((t, i) => {
    const k = sn.tracks[i];
    t.cells = k.cells.map((c) => c && { ...c });
    t.sounds = k.sounds.filter((c) => bank.includes(c.phrase)); // a sound may have been thrown away since
    t.tuneOf = k.tuneOf;
    t.flash = performance.now();
    if (!t.sounds.length) cast(t);
  });
  tuneDrums();
}
// Called as each loop starts, outside events: keep the loop if it is new.
function remember() {
  const sig = signature();
  if (history.length && history[history.length - 1].sig === sig) return;
  const i = history.findIndex((h) => h.sig === sig);
  if (i >= 0) history.splice(i, 1);
  history.push({ ...snap(), sig });
  if (history.length > 32) history.shift();
}
// An earlier loop that is quite unlike this one: other sounds on at least two
// parts, or as much difference again in the patterns.
function earlier() {
  const now = TRACKS.map((t) => JSON.stringify(t.cells));
  const scored = history.map((h) => {
    let score = 0;
    TRACKS.forEach((t, i) => {
      const k = h.tracks[i];
      if (!live(t) || !k.sounds.length || !bank.includes(k.sounds[0].phrase)) return;
      if (k.sounds[0] !== t.sounds[0]) score += 2;
      else if (JSON.stringify(k.cells) !== now[i]) score += 1;
    });
    return { h, score };
  }).filter((x) => x.score >= 4).sort((a, b) => b.score - a.score);
  return scored.length ? any(scored.slice(0, 3)).h : null;
}
// Two or four loops of something else, then straight back.
function bridge(asked) {
  const old = earlier();
  if (!asked && (!old || TRACKS.filter(live).length < 4)) return 'Nothing to make a bridge from yet.';
  const loops = any([2, 2, 4]), B = startAt(asked), L = nextLoop();
  begin({ name: 'bridge', late: [], main: null });
  const home = (e) => {
    if (!e.main) return;
    restore(e.main);
    for (const p of e.late) if (bank.includes(p)) integrate(p, true); // sounds that arrived during the bridge
  };
  const e0 = ev;
  e0.undo = () => home(e0); // if it is cut short
  at(B, (e) => {
    e.main = snap();
    if (old) {
      restore(old);
      const ago = loopCount - old.at;
      say(`Bridge: ${loops} loops of how it sounded ${ago} loop${ago === 1 ? '' : 's'} ago, then straight back.`);
    } else {
      newHarmony();
      for (const t of TRACKS) { cast(t, pool(), true); write(t); }
      say(`Bridge: nothing different enough to go back to yet, so ${loops} loops of something new, then straight back.`);
    }
  });
  at(L + loops * steps, (e) => { home(e); say('Back from the bridge.'); });
}

// The last beat or two of the loop: a couple of parts play something fast
// together and the rest get out of the way.
function bigFill(asked) {
  const act = TRACKS.filter(live);
  if (!act.length) return 'Nothing is playing to fill with.';
  let from, end;
  if (asked) { from = nextStep; end = Math.ceil((from + 4) / 8) * 8; } // from now to the next half bar
  else {
    const n = any(steps === 16 ? [4, 4, 8] : [4, 8, 8]);
    end = nextLoop();
    while (end - n <= nextStep) end += steps; // too late for this pass: end the next one
    from = end - n;
  }
  const len = end - from;
  const a = live(T.snare) && chance(0.7) ? T.snare : any(act), others = act.filter((t) => t !== a);
  const pair = others.length ? [a, any(others)] : [a];
  const parts = G.genFill(len, pair.map((t) => t.id), harmony, steps, scale().length);
  begin({ name: 'fill', cutAt: from, minor: true });
  for (const t of pair) for (const [i, cell] of parts[t.id]) t.once.set(from + i, { ...cell, ev: true });
  at(from, (e) => { e.off = ALL(); });
  at(end, () => {});
  if (asked) say(`A fill from ${listed(pair)}.`);
}

// The melody improvises for a few loops, alone or over one drum.
function solo(asked, wild = false) {
  if (!live(T.lead)) return 'A solo break needs the melody switched on, with a sound to play.';
  const loops = steps === 16 ? any([2, 4, 4]) : 2, B = startAt(asked), total = nextLoop() - B + loops * steps;
  // most of the band stays, each part pared down to its bones; now and then the melody is alone
  const band = TRACKS.filter((t) => t !== T.lead && live(t));
  const over = chance(0.12) ? [] : band.filter((t) => chance(0.75));
  if (!over.length && band.length && chance(0.8)) over.push(any(band));
  const thin = pared(over);
  begin({ name: wild ? 'wild' : 'solo' });
  // the crazy one has a second sound for its accents: from another recording if there is one
  let accent = null;
  if (wild) {
    const mine = T.lead.sounds[0], pitched = (c) => (c.pitch != null ? 0 : 1);
    const others = bank.flatMap((p) => p.cuts).filter((c) => !T.lead.sounds.includes(c) && c.dur >= 0.06);
    accent = others.sort((a, b) => (a.phrase === mine.phrase) - (b.phrase === mine.phrase) || pitched(a) - pitched(b) || Math.random() - 0.5)[0] || null;
  }
  for (const [o, cell] of G.genSolo(total, harmony, steps, scale().length, S.bends, wild, B % steps)) {
    const hit = accent && !cell.then && (cell.v >= 0.93 || cell.len >= 2);
    T.lead.once.set(B + o, { ...cell, ev: true, ...(hit ? { cut: accent, v: 1 } : {}) });
  }
  at(B, (e) => {
    e.off = ALL();
    e.thin = thin;
    T.lead.flash = performance.now();
    say(`${wild ? 'Crazy solo: the melody tears about' : 'Solo break: the melody improvises'} for ${loops} loops${accent ? `, with ${num(accent.phrase)} for the accents` : ''}, ${over.length ? `over a pared-down ${over.map((t) => t.name.toLowerCase()).join(', ')}` : 'alone'}.`);
  });
  at(B + total, () => say('The band is back.'));
}
// Parts pared down to their bones, for playing under something else.
function pared(parts) {
  return Object.fromEntries(parts.map((t) => [t.id, t.cells.map((c, s) => {
    const b = s % 16;
    if (!c) return null;
    if (t.id === 'kick') return b === 0 || ((b === 8 || b === 10) && chance(0.5)) ? { ...c, v: c.v * 0.85 } : null;
    if (t.id === 'snare') return b === 12 || (b === 4 && chance(0.5)) ? { ...c, v: c.v * 0.7 } : null;
    if (t.id === 'hat') return b % 4 === (t.cells[2] && !t.cells[0] ? 2 : 0) ? { ...c, v: Math.min(c.v, 0.5) } : null;
    if (t.id === 'bass') return b % 8 === 0 ? { ...c, v: c.v * 0.85, len: 3 } : null;
    return b === t.cells.slice(s - b, s - b + 16).findIndex(Boolean) ? { ...c, v: c.v * 0.7, len: 6 } : null; // chords: the first of each bar, held
  })]));
}

// The sample: one recording that has a lot going on in it is played as it
// was recorded, or cut up and scratched in rhythm, while the band stops or
// thins out.
let lastSample = null;
function interest(p) {
  const pitches = new Set(p.cuts.filter((c) => c.pitch != null).map((c) => Math.round(c.pitch))).size, flats = p.cuts.map((c) => c.flat);
  return Math.min(3, p.cuts.length / Math.max(0.3, p.duration) / 2) // many attacks in a short time
    + Math.min(2, pitches / 2) + (p.tune ? 1 : 0) // a pattern of pitches
    + Math.min(1.5, (Math.max(...flats) - Math.min(...flats)) * 4) // noise and tone both
    + Math.min(1.5, p.duration) - (p === lastSample ? 3 : 0) + Math.random();
}
function sample(asked) {
  const long = bank.filter((p) => p.duration >= 0.4);
  const p = asked && selected ? selected : long.sort((a, b) => interest(b) - interest(a))[0];
  if (!p) return 'No sound long enough to feature yet.';
  const scratch = chance(p.cuts.length >= 2 ? 0.55 : 0.3), B = startAt(asked), L = nextLoop();
  const total = scratch ? L - B + (steps === 16 ? any([1, 2, 2, 4]) : any([1, 1, 2])) * steps : Math.ceil((B + (p.duration + 0.05) / stepDur()) / steps) * steps - B;
  const drums = [T.kick, any([T.hat, T.snare])].filter(live), over = chance(scratch ? 0.7 : 0.4) ? drums : [];
  const shots = new Map();
  if (scratch) for (const g of G.genScratch(total, stepDur(), p.cuts.map((c) => c.t), p.duration)) {
    const n = B + Math.floor(g.s);
    shots.set(n, [...(shots.get(n) || []), { ...g, p, delay: g.s % 1 }]);
  } else shots.set(B, [{ p, at: 0, dur: p.duration }]);
  begin({ name: 'sample', shots });
  at(B, (e) => {
    e.off = ALL();
    e.thin = pared(over);
    say(`Sample: ${num(p)} ${scratch ? 'cut up and scratched' : 'played just as you recorded it'}, ${over.length ? `over a pared-down ${over.map((t) => t.name.toLowerCase()).join(' and ')}` : 'on its own'}.`);
  });
  at(B + total, () => say('The band is back.'));
  lastSample = p;
}

// Stop-time: the band stops short and leaves the end of the loop empty for
// you. Either the last beat goes silent, or there is one hit and then two
// beats (or a whole bar) of silence.
function stopTime(asked) {
  const act = TRACKS.filter(live);
  if (!act.length) return 'Nothing is playing to stop.';
  // the gaps it leaves by itself are never the short one, and never under a second and a half
  let kind = any(!asked ? ['hit', 'bar', 'bar'] : ['beat', 'hit', 'hit', 'bar', 'bar']);
  if (!asked && 8 * stepDur() < 1.5) kind = 'bar';
  const span = { beat: 4, hit: 8, bar: 16 }[kind], loops = chance(0.4) ? 2 : 1;
  let from = Math.floor(nextStep / steps) * steps + steps - span;
  while (from <= nextStep) from += steps;
  const gaps = Array.from({ length: loops }, (_, i) => ({ from: from + i * steps, to: from + i * steps + span }));
  begin({ name: 'stoptime', cutAt: from, gap: gaps[0], minor: !asked }); // the regular gaps do not count as the event of the moment
  gaps.forEach((gap, i) => {
    if (kind !== 'beat') for (const t of act) {
      const root = G.rootAt(harmony, gap.from % steps);
      t.once.set(gap.from, { v: t.id === 'hat' ? 0.9 : 1, len: 2, deg: t.id === 'lead' ? root + scale().length : root, degs: [root, root + 2, root + 4], ev: true });
    }
    at(gap.from, (e) => {
      e.off = ALL();
      const late = io.roundTripGuess(), sd = stepDur(); // what it plays reaches the microphone's clock this much later
      hearing = { t0: nextTime + late + 0.1 + (kind === 'beat' ? 0 : 1.5 * sd), t1: nextTime + late + span * sd };
    });
    at(gap.to, (e) => { e.off = new Set(); const next = gaps[i + 1]; if (next) { e.gap = next; e.cutAt = next.from; } });
  });
  const what = { beat: 'the last beat of the loop is left empty for you', hit: 'a hit, then two beats of silence for you', bar: 'a hit, then a whole bar of silence for you' }[kind];
  if (asked || !GAP_LOOPS[S.gaps]) say(`Stop-time: ${what}${loops > 1 ? ', twice' : ''}.`);
}

// Build + drop. The build takes everyone out and winds something up, with the whole mix swept by a
// filter; then a short silence; then the drop, everyone back with the bass tripled, distorted and
// wobbling. There are several builds and several drops, chosen separately. It ends in a breakdown.
//
// The wobble's rates, as steps to a cycle, one for each step the note starts on.
const WUBS = {
  mixed: [2, 1, 4, 4 / 3, 2, 8],
  growl: [8, 8, 4, 8, 4, 4, 8, 2],
  fast: [1, 1, 2, 1, 4 / 3, 1, 2, 2 / 3],
  triplet: [4 / 3, 4 / 3, 8 / 3, 4 / 3, 2 / 3, 4 / 3],
};
// Each writes its one-off notes from step B for `len` steps (the last `gap` of them stay empty); f is how far through, 0 to 1.
const BUILDS = [
  { id: 'roll', what: 'a snare roll that doubles and climbs', run(B, len, gap, n) {
    for (let i = 0; i < len - gap; i++) {
      const f = i / len, every = f < 0.5 ? 4 : f < 0.75 ? 2 : 1;
      if (i % every === 0 && live(T.snare)) T.snare.once.set(B + i, { v: 0.35 + 0.65 * f, len: 1, up: Math.round(f * 7), ev: true, ...(f > 0.85 ? { then: { v: 0.9 } } : {}) });
      if (i % 4 === 0 && f < 0.75 && live(T.kick)) T.kick.once.set(B + i, { v: 0.9, len: 2, ev: true });
      if (i % 2 === 0 && live(T.lead)) T.lead.once.set(B + i, { v: 0.4 + 0.5 * f, len: 2, deg: Math.floor(f * (n + 3)), scoop: -2, ev: true });
    }
  } },
  { id: 'kicks', what: 'the kick doubling and doubling again', run(B, len, gap, n) {
    for (let i = 0; i < len - gap; i++) {
      const f = i / len, every = f < 0.4 ? 4 : f < 0.7 ? 2 : 1;
      if (i % every === 0 && live(T.kick)) T.kick.once.set(B + i, { v: 0.6 + 0.4 * f, len: 1, up: f > 0.7 ? Math.round((f - 0.7) * 20) : 0, ev: true, ...(f > 0.9 ? { then: { v: 1 } } : {}) });
      if (i % 8 === 4 && live(T.snare)) T.snare.once.set(B + i, { v: 0.8, len: 2, ev: true });
      if (i % 2 === 1 && f > 0.4 && live(T.hat)) T.hat.once.set(B + i, { v: 0.3 + 0.6 * f, len: 1, ev: true });
      if (i % 8 === 0 && live(T.chord)) T.chord.once.set(B + i, { v: 0.5 + 0.4 * f, len: 3, degs: [0, 2, 4].map((d) => d + Math.floor(f * 4)), ev: true });
    }
  } },
  { id: 'climb', what: 'the melody climbing in a rhythm that tightens, over off-beat hats', run(B, len, gap, n) {
    const figure = any([[0, 3, 6], [0, 2, 3, 6], [0, 3, 4, 6, 7]]);
    for (let i = 0; i < len - gap; i++) {
      const f = i / len, bar = Math.floor(i / 8), on = f > 0.75 ? true : figure.includes(i % 8);
      if (on && live(T.lead)) T.lead.once.set(B + i, { v: 0.5 + 0.45 * f, len: f > 0.75 ? 1 : 2, deg: bar + (figure.indexOf(i % 8) % 3), ev: true, ...(f > 0.75 ? { then: { v: 0.8, deg: bar + 1 } } : {}) });
      if (i % 4 === 2 && live(T.hat)) T.hat.once.set(B + i, { v: 0.5 + 0.4 * f, len: 1, ev: true });
      if (i % 16 === 0 && live(T.kick)) T.kick.once.set(B + i, { v: 1, len: 3, ev: true });
      if (f > 0.75 && i % 2 === 0 && live(T.snare)) T.snare.once.set(B + i, { v: 0.5 + 0.5 * f, len: 1, ev: true });
    }
  } },
  { id: 'claps', what: 'held chords, and claps closing in', run(B, len, gap, n) {
    let i = 0, step = 8;
    while (i < len - gap) { // each clap comes sooner than the one before
      const f = i / len;
      if (live(T.snare)) T.snare.once.set(B + i, { v: 0.5 + 0.5 * f, len: 1, up: Math.round(f * 5), ev: true });
      else if (live(T.hat)) T.hat.once.set(B + i, { v: 0.5 + 0.5 * f, len: 1, ev: true });
      step = Math.max(1, f < 0.35 ? 8 : f < 0.6 ? 4 : f < 0.8 ? 2 : 1);
      i += step;
    }
    for (let j = 0; j < len - gap; j += 16) {
      const f = j / len;
      if (live(T.chord)) T.chord.once.set(B + j, { v: 0.55 + 0.4 * f, len: Math.min(14, len - gap - j), degs: [0, 2, 4].map((d) => d + Math.round(f * 3)), ev: true });
      if (live(T.bass)) T.bass.once.set(B + j, { v: 0.7, len: Math.min(12, len - gap - j), deg: 0, scoop: -2, ev: true });
    }
  } },
];
// Each sets up the drop at step D, which lasts until E. `e` is the event.
const DROPS = [
  { id: 'wobble', what: 'everyone, and the bass wobbling', run(e, D) {
    e.wub = WUBS.mixed;
  } },
  { id: 'growl', what: 'everyone, over a slow growling bass', run(e, D) {
    e.wub = WUBS.growl;
    for (let i = 0; D + i < e.end; i += 16) if (live(T.bass)) T.bass.once.set(D + i, { v: 1, len: 14, deg: G.rootAt(harmony, i % steps), wub: i % 32 ? 4 : 8, ...(i ? { scoop: -3 } : { fall: -24 }), ev: true });
  } },
  { id: 'fakeout', what: 'the kick and a fast wobbling bass alone for a bar, then everyone', run(e, D) {
    e.wub = WUBS.fast;
    e.off = new Set(TRACKS.map((t) => t.id).filter((id) => id !== 'kick' && id !== 'bass'));
    at(D + 16, (e) => { e.off = new Set(); if (live(T.snare)) T.snare.once.set(D + 16, { v: 1, len: 2, ev: true }); });
  } },
  { id: 'trade', what: 'the band and the bass taking it in turns, half a bar each', run(e, D) {
    e.wub = WUBS.triplet;
    const band = new Set(['bass']), alone = new Set(TRACKS.map((t) => t.id).filter((id) => id !== 'bass' && id !== 'kick'));
    for (let i = 0; D + i < e.end; i += 8) {
      const solo = i % 16 === 8;
      at(D + i, (e) => { e.off = solo ? alone : i % 32 === 0 ? new Set() : band; });
      if (solo && live(T.bass)) T.bass.once.set(D + i, { v: 1, len: 7, deg: G.rootAt(harmony, i % steps) + (i % 32 === 8 ? 0 : 2), wub: i % 32 === 8 ? 2 : 4 / 3, scoop: i % 32 === 8 ? 0 : -5, ev: true });
    }
  } },
  { id: 'stabs', what: 'everyone, and the bass in short wobbling stabs', run(e, D) {
    e.wub = WUBS.mixed;
    const where = any([[0, 3, 6, 10, 12], [0, 6, 8, 11, 14], [0, 2, 3, 8, 10, 11]]);
    at(D, (e) => { e.off = new Set(['bass']); });
    for (let i = 0; D + i < e.end; i += 16) where.forEach((s, k) => {
      if (D + i + s < e.end && live(T.bass)) T.bass.once.set(D + i + s, { v: k ? 0.85 : 1, len: Math.min(2, (where[k + 1] ?? 16) - s), deg: G.rootAt(harmony, (i + s) % steps) + (k === where.length - 1 ? 4 : 0), wub: WUBS.fast[(i / 16 + k) % WUBS.fast.length] * 2, ev: true });
    });
  } },
];
let lastBuild = null, lastDrop = null;
function drop(asked) {
  const act = TRACKS.filter(live);
  if (act.length < 2) return 'A drop needs more parts playing.';
  const B = startAt(asked), n = scale().length, loops = steps === 16 ? 4 : 2;
  let D = nextLoop();
  while (D - B < (asked ? 16 : 32)) D += steps;
  const len = D - B, E = D + loops * steps, gap = any([2, 2, 4]); // steps of nothing before the drop
  const build = any(BUILDS.filter((x) => x !== lastBuild)), kind = any(DROPS.filter((x) => x !== lastDrop)); // never the same twice running
  lastBuild = build; lastDrop = kind;
  begin({ name: 'drop', end: E, undo: () => { if (fx) fx.settle(); } });
  build.run(B, len, gap, n);
  at(B, (e) => {
    e.off = ALL();
    e.cutAt = D - gap;
    FX().rise(nextTime, nextTime + len * stepDur());
    say(`Building up to a drop: ${build.what}.`);
  });
  at(D, (e) => {
    e.off = new Set();
    e.cutAt = 0;
    const root = G.rootAt(harmony, 0);
    if (live(T.kick)) T.kick.once.set(D, { v: 1, len: 2, ev: true });
    if (live(T.bass) && !T.bass.once.has(D)) T.bass.once.set(D, { v: 1, len: 8, deg: root, wub: 1, fall: -24, ev: true });
    kind.run(e, D);
    say(`The drop: ${kind.what}, for ${loops} loops.`);
  });
  at(E, () => { say('Out of the drop.'); breakdown(false); });
}

const lively = (n) => () => TRACKS.filter(live).length >= n;
const EVENTS = [
  { id: 'breakdown', label: 'Breakdown', w: 3, run: breakdown, ok: lively(3), what: 'Down to one or two parts for a couple of loops, then one part back per loop' },
  { id: 'dropout', label: 'Drop out', w: 3, run: dropout, ok: lively(3), what: 'One or two parts sit out for a few loops' },
  { id: 'bridge', label: 'Bridge', w: 2, run: bridge, ok: () => lively(4)() && !!earlier(), what: 'Two or four loops of how it sounded a while ago, then straight back' },
  { id: 'fill', label: 'Big fill', w: 0, run: bigFill, what: 'Two parts play something fast; the rest get out of the way' },
  { id: 'solo', label: 'Solo break', w: 2, run: (asked) => solo(asked), ok: () => live(T.lead), what: 'The melody improvises for a few loops over a pared-down band' },
  { id: 'wild', label: 'Crazy solo', w: 1, run: (asked) => solo(asked, true), ok: () => live(T.lead), what: 'The melody tears about in fast runs for a few loops' },
  { id: 'sample', label: 'Sample', w: 2, run: sample, ok: () => bank.some((p) => p.duration >= 0.4), what: 'One recording is played as it was, or scratched, while the band stops or thins out' },
  { id: 'drop', label: 'Build + drop', w: 1, wide: true, run: drop, ok: lively(3), what: 'A build-up, then everything at once with a wobbling bass, ending in a breakdown' },
];
// As each loop starts: begin the event that was up next, maybe choose the
// one to come after this loop (its lamp blinks meanwhile), and the regular
// gap or fill.
function onLoop() {
  loopCount++;
  const bars = steps / 16, every = EVOLVE_BARS[S.evolve];
  for (const fn of queue.splice(0)) fn(); // whatever was asked for during the last loop
  if (every && !ev && loopCount > 2 && loopCount * bars - lastChange >= every) { lastChange = loopCount * bars; change(); }
  if (ev) return;
  remember();
  idle++;
  styleLoops++;
  if (nextStyle) { const st = nextStyle; nextStyle = null; planned = null; setStyle(st); } // the style that was up next
  else if (STYLE_BARS[S.styles] && !planned && styleLoops * bars >= STYLE_BARS[S.styles] && chance(0.25 * bars)) nextStyle = any(STYLES.filter((x) => x !== STYLE));
  if (planned) { const e = planned; planned = null; e.run(false); if (ev) return; }
  if (S.events && !nextStyle && idle * bars > EVENT_REST[S.events] && chance(Math.min(0.9, EVENT_ODDS[S.events] * bars))) {
    const weight = (e) => e.w * ((STYLE.w && STYLE.w[e.id]) ?? 1);
    const open = EVENTS.filter((e) => weight(e) && e.id !== lastEvent && e.ok());
    let r = Math.random() * open.reduce((a, e) => a + weight(e), 0);
    planned = open.find((e) => (r -= weight(e)) < 0) || null;
  }
  if (GAP_LOOPS[S.gaps] && loopCount % GAP_LOOPS[S.gaps] === 0) { stopTime(false); return; }
  if (FILL_LOOPS[S.fills] && STYLE.fills !== false && loopCount % FILL_LOOPS[S.fills] === FILL_LOOPS[S.fills] - 1) bigFill(false); // not the loops the gaps fall on
}

// ---------- the scheduler ----------
function play() {
  if (!bank.length) return;
  io.ensure();
  playing = true;
  nextStep = 0; barCount = 0; loopCount = 0; idle = 0; lastChange = 0; styleLoops = 0; played.length = 0;
  applyFx();
  nextTime = io.ctx.currentTime + 0.08;
  if (!HARNESS) { timer = setInterval(() => pump(document.hidden ? AWAY : 0), 25); pump(); }
  renderTransport();
}
function stop() {
  cancel();
  planned = null; nextStyle = null;
  hearing = null;
  playing = false;
  if (glide) setTempo(glide.to); // stopped part of the way to a new tempo: it starts again at the new one
  for (const fn of queue.splice(0)) fn();
  clearInterval(timer);
  io.stopAll();
  for (const t of TRACKS) t.once.clear();
  renderTransport();
}
// `extra` schedules further ahead than usual, before something slow is about to hold everything up.
function pump(extra = 0) {
  const now = io.ctx.currentTime, ahead = now + 0.12 + extra;
  if (nextTime < now - 0.05) nextTime = now + 0.05; // it fell behind (the page was asleep): carry on from now, not with everything it missed at once
  while (nextTime < ahead) tick();
}
// Schedule one step.
function tick() {
  const s = nextStep % steps;
  if (glide) glideOn();
  runActs();
  if (s === 0) { onLoop(); runActs(); }
  if (s % 16 === 0) onBar();
  const when = nextTime + (s % 2 ? (STYLE.swing ?? SWING[S.swing]) * stepDur() : 0);
  for (const t of TRACKS) {
    const cell = t.once.get(nextStep) || (ev && ev.thin && ev.thin[t.id] ? ev.thin[t.id][s] : ev && ev.off.has(t.id) ? null : t.cells[s]);
    t.once.delete(nextStep);
    if (cell && live(t)) sound(t, cell, when, nextStep);
  }
  if (ev && ev.shots) for (const sh of ev.shots.get(nextStep) || []) shot(sh, when);
  played.push({ n: nextStep, t: nextTime });
  if (played.length > 64) played.shift();
  nextStep++;
  nextTime += stepDur();
}
function onBar() { barCount++; }
// With the page in the background (another app, or the screen off) a browser runs timers once a second
// or less, so the loop is scheduled several seconds ahead and goes on playing. If timers stop
// altogether it runs out and falls silent, and picks up again when the page comes back.
const AWAY = 4;
document.addEventListener('visibilitychange', () => { if (playing && !HARNESS && document.hidden) pump(AWAY); });
if (navigator.mediaSession && !HARNESS) { // the lock screen's play and pause
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: 'Echolaliator looper' });
    navigator.mediaSession.setActionHandler('play', () => { if (!playing) play(); });
    navigator.mediaSession.setActionHandler('pause', () => { if (playing) stop(); });
  } catch {}
}

const NONE = {};
// A note that outlasts its piece of recording is played from a loop made from the piece, once for
// each piece. The loop is a whole number of the sound's waves long, so it can go round without a
// click. If the piece holds a second or more of steady sound, the loop is that (up to two seconds),
// its end faded into what came just before its start. If not, a loop of 1.2 seconds is built from
// overlapping grains of what there is, each taken from a different place but in step with the
// others, so that a short sound does not turn into a buzz of the same few waves.
const LOOP_MIN = 1, LOOP_MAX = 2, LOOP_BUILT = 1.2, GRAIN = 0.24;
function sustain(c) {
  if (c.round) return c.round;
  const h = c.held, sr = io.sr, x = c.phrase.buffer.getChannelData(0);
  const wave = c.pitch != null ? sr / (440 * 2 ** ((c.pitch - 69) / 12)) : 0; // one wave, in samples
  const a = Math.max(0, Math.min(Math.round(((h ? h.t : c.t) + 0.03) * sr), x.length - 64));
  const have = Math.min(x.length - a, Math.round((h ? Math.max(0.06, h.dur - 0.06) : Math.max(0.04, c.dur * 0.6)) * sr));
  let n, out;
  if (have >= LOOP_MIN * sr) {
    const len = Math.min(have, LOOP_MAX * sr);
    n = Math.round(wave ? Math.max(1, Math.floor(len / wave)) * wave : len);
    out = Float32Array.from(x.subarray(a, a + n));
    const fade = Math.min(Math.round(0.03 * sr), n >> 1, a);
    for (let k = 0; k < fade; k++) { const w = (k + 1) / (fade + 1), i = n - fade + k; out[i] = out[i] * (1 - w) + x[a - fade + k] * w; }
  } else {
    n = Math.round(wave ? Math.round((LOOP_BUILT * sr) / wave) * wave : LOOP_BUILT * sr);
    out = new Float32Array(n);
    let seed = (a * 31 + n) >>> 0;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const most = Math.max(64, Math.min(Math.round(GRAIN * sr), have - Math.ceil(wave))); // leave a wave's room to line each grain up
    const count = Math.max(2, Math.ceil((2 * n) / most)), hop = n / count, g = Math.min(have, Math.floor(2 * hop)), free = have - g;
    for (let k = 0; k < count; k++) {
      const o = Math.round(k * hop), ph = wave ? o % wave : 0;
      const r = Math.round(wave && free >= ph ? ph + Math.floor(rnd() * (Math.floor((free - ph) / wave) + 1)) * wave : rnd() * free);
      for (let i = 0; i < g; i++) out[(o + i) % n] += x[a + r + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / g));
    }
  }
  const buffer = io.ctx.createBuffer(1, n, sr);
  buffer.copyToChannel(out, 0);
  return (c.round = { buffer, loop: [0, n / sr] });
}
// The shape of a long note in a style that asks for one (Ambient): it swells and sinks back, a
// low-pass filter opens as it swells and closes again more slowly, wandering up and down on the
// way; it is doubled slightly out of tune, so the two beat slowly against each other; and a
// melody note gets a vibrato that comes in late. `i` is which note of a chord. (Nothing is moved
// from side to side: that would make the whole mix two channels, at a third more work.)
const SHAPES = {
  //        swell: share of the note, least, most (s)   sag   filter: start, peak (+ by loudness), end (Hz)   wander (seconds between turns, octaves)
  chord: { swell: [0.35, 0.3, 2.5], sag: 0.55, lp: [320, 1500, 2600, 650], q: 1.1, lfo: [1.7, 0.5], layers: [{ cents: -5, gain: 0.62 }, { cents: 6, gain: 0.62 }] },
  lead: { swell: [0.2, 0.08, 0.9], sag: 0.6, lp: [700, 3200, 2600, 1300], q: 1.3, lfo: [1.3, 0.4], layers: [{ gain: 0.75 }, { cents: 8, gain: 0.45 }], vib: { hz: 5.2, cents: 14, after: 0.4 } },
  bass: { swell: [0.3, 0.2, 1.5], sag: 0.7, lp: [160, 520, 260, 240], q: 0.9, lfo: [2.3, 0.35] },
};
function shaped(id, dur, v, n, i = 0) {
  const P = SHAPES[id];
  if (!P || dur < 0.5) return null;
  const att = Math.max(P.swell[1], Math.min(P.swell[2], dur * P.swell[0])), top = Math.min(dur * 0.6, att * 1.3), turn = (n * 7 + i * 3) % 5;
  // the cutoff: up to its peak, then down to where it ends, turning aside every so often (each note at its own pace)
  const peak = P.lp[1] + P.lp[2] * v, every = P.lfo[0] * (1 + turn * 0.17), env = [[0, P.lp[0]], [top, peak]];
  for (let t = top + every, j = 0; t < dur - every * 0.5; t += every, j++) {
    const line = peak * (P.lp[3] / peak) ** ((t - top) / (dur - top)); // where a straight fall would have it
    env.push([t, line * 2 ** ((j % 2 ? 1 : -1) * P.lfo[1] * (0.6 + 0.4 * (((turn + j) * 3) % 4) / 3))]);
  }
  env.push([dur, P.lp[3]]);
  return { att, sag: P.sag, layers: P.layers || null, vib: P.vib || null, filter: { q: P.q, env } };
}
// The key note, in the octave nearest to a given pitch.
const keyMidi = (near) => (keyPc == null ? near : near + ((((keyPc - near) % 12) + 18) % 12) - 6);
// Where each part sits from left (-1) to right (1). The kick and the bass stay in the middle, where
// the weight is; the snare and the hat lean apart; the notes of a chord are spread across; the
// melody wanders slowly from one side to the other. A sound placed to one side is spread over two
// speakers at less than full level in each, so it is turned up a little to stay as loud as it was.
const LEAD_REACH = 7; // semitones the melody may shift a sound, up or down
const PAN = { snare: -0.2, hat: 0.4 }, SPREAD = 0.55, WANDER = 0.4, PANNED = 1.3;
function sound(t, cell, when, n) {
  const sd = stepDur();
  if (cell.then) { // two notes in one step
    sound(t, { ...cell, then: null, len: 0.5 }, when, n);
    sound(t, { ...cell, ...cell.then, then: null, len: 0.5 }, when + sd / 2, n);
    return;
  }
  const room = ev && ev.cutAt > n ? (ev.cutAt - n) * sd : Infinity; // nothing rings on into a silence that is coming
  // how the style treats this part (see STYLES), and where the sound goes
  const F = STYLE.fx[t.id] || NONE, X = FX(), level = F.gain || 1;
  const wub = t.id === 'bass' ? cell.wub || (ev && ev.wub ? ev.wub[n % ev.wub.length] : 0) : 0;
  const echo = cell.echo ?? F.echo, verb = cell.verb ?? F.verb, thick = wub ? 3 : F.thick;
  const route = { to: F.drive || wub ? X.drive : X.dry, sends: echo || verb ? [...(echo ? [[X.echo, echo]] : []), ...(verb ? [[X.verb, verb]] : [])] : null };
  if (F.att) route.att = F.att;
  if (F.rel) route.rel = Math.min(F.rel, room);
  if (wub) route.filter = { freq: 110, q: 7, lfo: { hz: 1 / (wub * sd), octaves: 4.5 } };
  else if (F.lp) route.filter = { freq: F.lp, q: 0.7 };
  if (thick) route.layers = thick === 3 ? [{ gain: 0.6 }, { cents: -1193, gain: 0.6 }, { cents: 11, gain: 0.4 }] : [{ gain: 0.7 }, { cents: -1200, gain: 0.6 }];
  const held = F.sus || wub;
  if (t.drum) {
    const c = cell.cut || (cell.v < 0.5 && t.sounds.length > 1 ? t.sounds[1 + ((n % steps) % (t.sounds.length - 1))] : t.sounds[0]), rate = 2 ** ((t.shift + (cell.up || 0)) / 12); // quiet hits use the other pieces
    const max = t.id === 'hat' ? 0.16 : t.id === 'kick' ? 0.45 : 0.4; // long enough to take in what follows the attack
    seen(c.phrase, c.t, when, Math.min((c.phrase.duration - c.t) / rate, max, room), rate);
    const side = PAN[t.id] ? PAN[t.id] * (cell.v < 0.5 && t.id === 'hat' ? -1 : 1) : 0; // the hat's quiet hits answer from the other side
    io.play({ ...route, ...(side ? { pan: { at: side } } : null), buffer: c.phrase.buffer, when, offset: c.t, dur: Math.min((c.phrase.duration - c.t) / rate, max, room), gain: (c.punch || c.gain) * cell.v ** 1.6 * (t.id === 'hat' ? 0.5 : 1) * level * (side ? PANNED : 1), rate, decay: true });
    return;
  }
  if (t.id === 'chord') {
    // One sound layered at each note of the voicing. The whole voicing is moved by octaves to
    // sit around the pitch the sound was recorded at; the more notes, the quieter each one.
    const c = cell.cut || t.sounds[0], own = c.pitch != null ? c.pitch : keyMidi(60), k = cell.degs.length;
    const semis = cell.degs.map((d) => keyMidi(own) + G.degToSemis(scale(), d));
    const lift = 12 * Math.round((own - semis.reduce((a, b) => a + b, 0) / k) / 12);
    const from = c.held.t - c.t > 0.4 ? c.held.t - 0.3 : c.t, end = c.held.t + c.held.dur + 0.6; // from its own attack, ringing on after the held note
    if (held) seen(c.phrase, c.held.t, when, Math.min(Math.max(cell.len * sd, 0.5), room), 1, { from: c.held.t, span: Math.max(0.05, c.held.dur) });
    else seen(c.phrase, from, when, Math.min(end - from, Math.max(cell.len * sd * 1.8, 0.5), room));
    semis.forEach((x, i) => {
      let target = x + lift;
      while (target - own > 12) target -= 12;
      while (own - target > 12) target += 12;
      const rate = 2 ** ((target - own) / 12), len = held ? Math.min(Math.max(cell.len * sd, 0.5), room) : 0;
      io.play({
        ...route, ...(F.shape && held ? shaped('chord', len, cell.v, n, i) : null), ...(held ? { ...sustain(c), offset: 0 } : { buffer: c.phrase.buffer, offset: from }), when: when + i * (cell.roll || 0), rate,
        pan: { at: k > 1 ? SPREAD * ((2 * i) / (k - 1) - 1) : 0 }, // low notes to the left, high to the right
        dur: held ? len : Math.min((end - from) / rate, Math.max(cell.len * sd * 1.8, 0.5), room),
        gain: (c.gain * cell.v ** 1.6 * 0.55 * (i === 0 || i === k - 1 ? 1 : 0.8) * level * PANNED) / Math.sqrt(k),
      });
    });
    return;
  }
  const degs = [cell.deg];
  const turn = t.cells.slice(0, n % steps).filter(Boolean).length; // which note of the loop this is
  degs.forEach((deg) => {
    const main = cell.cut || t.sounds[0]; // a chord is always one sound, layered
    // an unpitched sound is treated as if it were the key note
    const base = main.pitch != null ? main.pitch : keyMidi(60);
    let target = keyMidi(base) + G.degToSemis(scale(), deg) + (cell.semi || 0);
    // Sounds stay near where they were recorded. The note is moved by octaves until it is within
    // half an octave of a piece's pitch, and the piece that then needs the least shifting plays it.
    // The melody is allowed further: up to a fifth either way before a note changes octave, so that
    // a tune keeps its shape.
    const reach = t.id === 'lead' ? LEAD_REACH : 6;
    const near = (own) => { let x = target; while (x - own > reach) x -= 12; while (own - x > reach) x += 12; return x; };
    const shift = (x) => Math.abs(near(x.pitch) - x.pitch);
    let c = main;
    if (!cell.cut && t.sounds.length > 1) {
      if (main.pitch == null) c = t.sounds[turn % t.sounds.length]; // its pieces in turn, the same each time round
      else {
        c = t.sounds.reduce((best, x) => (shift(x) < shift(best) ? x : best));
        const next = t.sounds[turn % t.sounds.length]; // every fourth note of the melody: whichever piece is next, if it fits nearly as well
        if (t.id === 'lead' && !cell.ev && turn % 4 === 3 && shift(next) <= 2) c = next;
      }
    }
    const own = c.pitch != null ? c.pitch : keyMidi(60);
    target = near(own);
    if (t.id === 'lead') {
      // less than a third of a semitone away: played just as it was recorded
      if (Math.abs(target - own) < 0.34) target = own;
    } else if (own > 57) target -= 12; // a bass sound recorded high comes down one octave, and no more
    const rate = Math.max(0.25, Math.min(4, 2 ** ((target - own) / 12)));
    // More of the recording than the note strictly needs. A chord starts at the sound's own attack
    // and rings on after its held note; bass and melody notes run on into whatever came next.
    const from = c.t, end = c.phrase.duration, want = cell.len * sd * (cell.len >= 2 ? 1.7 : 1.25);
    const long = held && want > (end - from) / rate; // longer than the recording goes on: go round its held part
    const len = long ? Math.min(cell.len * sd, room) : Math.min((end - from) / rate, want, room);
    if (long) seen(c.phrase, c.t, when, len, rate, c.held ? { from: c.held.t, span: Math.max(0.05, c.held.dur) } : { from: c.t, span: Math.max(0.05, c.dur * 0.6) });
    else seen(c.phrase, from, when, len, rate);
    io.play({
      ...route, ...(F.shape ? shaped(t.id, len, cell.v, n) : null), ...(long ? { ...sustain(c), offset: 0 } : { buffer: c.phrase.buffer, offset: from }), when, rate,
      dur: len,
      ...(t.id === 'lead' ? { pan: { at: WANDER * Math.sin(when * 0.37) } } : null), // from side to side and back in seventeen seconds
      gain: c.gain * cell.v ** 1.6 * (t.id === 'bass' ? 0.9 : 0.75 * PANNED) * level,
      scoop: S.bends ? cell.scoop : 0, fall: S.bends ? cell.fall : 0,
    });
  });
}
// For the picture of the bank on the front panel: this recording is about to sound from `pos` seconds in, at this
// speed (backwards if it is less than 0), for `dur` seconds; `round` if it goes round a stretch of itself (see sustain).
function seen(p, pos, when, dur, rate = 1, round = null) {
  if (!HARNESS) orbit.note({ p, pos, when, dur, rate, round });
}
// One piece of a recording played by an event (the sample event), forwards or backwards.
function shot(sh, when) {
  const p = sh.p, sd = stepDur(), rate = sh.rate || 1, dur = sh.dur ?? sh.len * sd;
  seen(p, sh.rev ? sh.at + dur * rate : sh.at, when + (sh.delay || 0) * sd, dur, sh.rev ? -rate : rate);
  let buffer = p.buffer, offset = sh.at;
  if (sh.rev) {
    if (!p.rev) { p.rev = io.ctx.createBuffer(1, p.buffer.length, io.sr); p.rev.copyToChannel(Float32Array.from(p.buffer.getChannelData(0)).reverse(), 0); }
    buffer = p.rev;
    offset = Math.max(0, p.duration - (sh.at + dur * rate));
  }
  const level = Math.min(3, 0.45 / Math.max(0.05, p.peak || 0.3));
  io.play({ buffer, when: when + (sh.delay || 0) * sd, offset, dur, rate, gain: level * (sh.v || 1), scoop: sh.scoop || 0, fall: sh.fall || 0 });
}
// The echo keeps time with the loop (in Dub, not quite).
function applyFx(at = HARNESS ? nextTime : io.ctx && io.ctx.currentTime) {
  if (!io.ctx) return;
  const e = STYLE.echo;
  FX().setEcho({ time: e.steps * stepDur() * (e.late || 1), feedback: e.feedback, level: e.level, wobble: e.wobble || 0 }, at);
}
// Change style: its tempo, its patterns for every part, its effects. Electro keeps whatever tempo it was left at.
function setStyle(st) {
  if (st === STYLE) return;
  if (STYLE.id === 'electro') homeBpm = glide ? glide.to : S.bpm;
  cancel();
  planned = null; nextStyle = null; styleLoops = 0;
  STYLE = st;
  setTempo(st.id === 'electro' ? homeBpm : st.bpm, true);
  history.length = 0; // the bridge does not go back to another style
  if (bank.length) for (const t of TRACKS) { write(t); t.once.clear(); }
  say(`Style: ${st.label}.`);
  renderStyle();
  if (st.id === 'minimal' && playing) breakdown(true, [T.hat, T.lead]); // it starts with two parts and the rest come in one by one
}
const renderStyle = () => { $('styleMenu').value = STYLE.id; };
// With `ease` and the loop playing, the tempo gets there over two bars, a little at each step
// (see tick); otherwise at once.
const GLIDE = 32; // steps a change of tempo takes
let glide = null; // { to, by }: where the tempo is going, and how far it moves at each step
function setTempo(bpm, ease = false) {
  const to = Math.max(50, Math.min(180, Math.round(bpm)));
  if (ease && playing && to !== S.bpm) { glide = { to, by: (to - S.bpm) / GLIDE }; return; }
  glide = null;
  S.bpm = to;
  applyFx();
  $('tempo').value = S.bpm;
  $('tempoOut').textContent = S.bpm;
}
function glideOn() {
  S.bpm += glide.by;
  if ((glide.to - S.bpm) * glide.by <= 0.0001) { S.bpm = glide.to; glide = null; }
  applyFx(nextTime);
  $('tempo').value = Math.round(S.bpm);
  $('tempoOut').textContent = Math.round(S.bpm);
}

// ---------- the microphone ----------
// The loop plays out loud, so it records only when it has reason to: until
// there is a first sound, in the gaps stop-time leaves, and when you press
// Record (which silences the loop until the recording is done). A sound is
// whatever stands out from the room: `floorDb` follows the level of the room
// while it is recording nothing, and the threshold sits above that.
let hearing = null; // the gap now or next, in audio-clock time as the microphone sees it
let manual = null; // recording because Record was pressed: { t0 }
let floorDb = -60, lowest = 0;
const loopDur = () => steps * stepDur();
const threshold = () => floorDb + 10;
const openAt = (t) => (manual ? t >= manual.t0 : !bank.length || (playing && !!hearing && t >= hearing.t0 && t <= hearing.t1));
function onChunk(chunk, t) {
  levelDb = rmsDb(chunk);
  const open = openAt(t);
  if (io.tapeMic) io.tapeMic(open || seg.active); // a recording of what it plays also holds what it is given to play with
  if (seg.active) lowest = Math.min(lowest, levelDb);
  else if (open) { // follow the room: down quickly, up slowly
    const d = levelDb - floorDb;
    floorDb = Math.max(-80, Math.min(-22, floorDb + (d < 0 ? d * 0.25 : Math.min(d, (2 * chunk.length) / io.sr))));
    lowest = 0;
  }
  if (open) seg.feed(chunk, levelDb, t);
  else if (seg.active && hearing && t <= hearing.t1 + 0.15) seg.feed(chunk, levelDb, t); // a moment to finish
  else if (seg.active) seg.finish(); // the band is back: whatever was being recorded ends here
  else seg.pre.length = 0;
  if (manual) { // Record lets go by itself when a sound ends (see onPhrase); also if nothing comes, or after a while whatever happens
    if ((!seg.active && t > manual.t0 + 5) || t > manual.t0 + Math.max(6, loopDur() + 2)) record(false);
  }
}
// Record now. While the loop is playing it goes silent (it keeps time) until the recording is done.
async function record(on) {
  if (on) {
    if (!listening) await listen(true);
    if (!listening || manual) return;
    seg.reset();
    const now = io.ctx.currentTime;
    manual = { t0: now + (playing ? io.roundTripGuess() + 0.1 : 0) };
    io.master.gain.setTargetAtTime(0, now, 0.01);
  } else if (manual) {
    manual = null;
    if (seg && seg.active) seg.finish();
    io.master.gain.setTargetAtTime(1, io.ctx.currentTime, 0.02);
  }
  renderTransport();
}
// The first recording is the whole band for a while, so it has to have
// something in it: two seconds of sound, or three separate notes. Until then
// what has been recorded is kept and the next sound is added to it.
let first = null, firstTimer = 0;
function onPhrase(samples) {
  if (manual) record(false);
  if (bank.length) { take(samples); return; }
  clearTimeout(firstTimer);
  if (first) { const all = new Float32Array(first.length + samples.length); all.set(first); all.set(samples, first.length); samples = all; }
  const most = Math.round(4 * io.sr);
  if (samples.length >= most) samples = samples.slice(0, most);
  const p = analyse(samples); // looked at once, and kept if it will do
  if (samples.length >= Math.min(most, 2 * io.sr) || p.cuts.length >= 3) { first = null; take(samples, p); return; }
  first = samples;
  const settle = () => { // nothing more is coming: make do
    if (!first || bank.length) return;
    if (seg && seg.active) { firstTimer = setTimeout(settle, 1500); return; }
    const all = first;
    first = null;
    take(all);
  };
  firstTimer = setTimeout(settle, 5000);
}
// Cutting a recording up takes long enough to hold up the loop, so the loop is scheduled a little further ahead first.
function analyse(samples) {
  if (playing && !HARNESS) pump(0.35);
  return makePhrase(samples, io.sr, io.ctx, { fine: true, dry: true });
}
function take(samples, p = analyse(samples)) {
  claim(p);
  bank.push(p);
  if (bank.length > 24) remove(bank.find((x) => x !== p && !TRACKS.some((t) => t.sounds.some((c) => c.phrase === x))) || bank[0], true);
  integrate(p); // a new sound is heard straight away; every other change waits for the loop to come round
  orbit.arrive(p, bank.length === 1); // the first one is shown going into the bank slowly enough to follow
  renderBank();
  renderTransport();
}
async function listen(on) {
  if (on) {
    io.ensure();
    try { await io.openMic(); } catch (err) { say('Could not open the microphone: ' + err.message); return; }
    if (!seg) seg = new Segmenter(io.sr, () => ({ threshold: threshold(), pause: !bank.length ? 0.9 : manual ? 0.6 : 5, minDur: 0.06, minLoud: 4, maxDur: loopDur() }), onPhrase);
  } else { record(false); io.closeMic(); if (seg) seg.reset(); levelDb = -100; }
  listening = on;
  renderTransport();
  renderMics();
}
// With more than one microphone to choose from (headphones in, say), a list of them in the settings.
function renderMics() {
  const list = io.mics || [];
  $('micPick').hidden = list.length < 2;
  $('micSelect').replaceChildren(...list.map((m) => { const o = el('option', '', m.label); o.value = m.id; o.selected = m.label === io.micLabel; return o; }));
}
// A recording of what it plays, to keep: started and stopped in the settings, then saved or shared.
let tape = null; // { t0, timer } while recording; { blob, name, url, secs } once stopped
const clock = (secs) => `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;
function renderTape() {
  const on = !!(tape && tape.t0);
  $('tape').setAttribute('aria-pressed', on);
  $('tapeLabel').textContent = on ? `Stop recording · ${clock((performance.now() - tape.t0) / 1000)}` : tape ? 'Record again' : 'Record what it plays and hears';
  $('tapeSave').hidden = $('tapePlay').hidden = !tape || on;
  if (tape && !on) $('tapeSave').textContent = `Save (${clock(tape.secs)}, .${tape.name.split('.').pop()})`;
  $('openSettings').classList.toggle('taping', on);
}
async function toggleTape() {
  if (tape && tape.t0) {
    const { t0, timer } = tape;
    clearInterval(timer);
    const r = await io.stopRecording();
    if (!r || !r.blob.size) { tape = null; say('Nothing was recorded.'); renderTape(); return; }
    const d = new Date(), two = (x) => String(x).padStart(2, '0');
    const name = `echolaliator-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.${r.ext}`;
    tape = { blob: r.blob, name, url: URL.createObjectURL(r.blob), secs: (performance.now() - t0) / 1000 };
    $('tapePlay').src = tape.url;
  } else {
    if (tape && tape.url) URL.revokeObjectURL(tape.url);
    if (!io.startRecording()) { say('This browser cannot record its own sound.'); return; }
    tape = { t0: performance.now(), timer: setInterval(renderTape, 500) };
  }
  renderTape();
}
// Hand the file to the phone's share sheet (Files, AirDrop, Messages...) where there is one; otherwise download it.
async function saveTape() {
  if (!tape || !tape.blob) return;
  const file = new File([tape.blob], tape.name, { type: tape.blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (err) { if (err.name === 'AbortError') return; } }
  const a = el('a');
  a.href = tape.url; a.download = tape.name;
  document.body.append(a); a.click(); a.remove();
}
function remove(p, quiet) {
  bank.splice(bank.indexOf(p), 1);
  p.gone = true;
  if (selected === p) selected = null;
  if (!bank.length) { stop(); first = null; history.length = 0; for (const t of TRACKS) { t.sounds = []; t.cells = []; } keyPc = null; renderKey(); lastSaid = ''; }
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
    if (heard && heard.p === p) { b.classList.add('playing'); b.style.setProperty('--dur', p.duration + 's'); b.style.setProperty('--at', -(io.ctx.currentTime - heard.t0) + 's'); }
    b.onclick = () => {
      if (stopped === p) { renderBank(); return; } // the tap that stopped it
      selected = selected === p ? null : p;
      if (selected) audition(p);
      renderBank();
    };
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
    b.onclick = () => later(() => { if (!bank.includes(p)) return; cast(t, p.cuts); soon(t); say(`You made sound ${p.id} the ${t.name.toLowerCase()}.`); renderBank(); });
    return b;
  }));
}
// Hearing one sound on its own. Any tap or key anywhere stops it.
let heard = null, stopped = null;
function audition(p) {
  io.ensure();
  hush();
  const t0 = io.ctx.currentTime + 0.02;
  const src = io.play({ buffer: p.buffer, when: t0, dur: p.duration, gain: Math.min(3, 0.45 / Math.max(0.05, ...p.cuts.map((c) => c.peak))) });
  const mine = heard = { p, src, t0 };
  src.addEventListener('ended', () => { if (heard === mine) { heard = null; unlight(); } });
}
function hush() {
  stopped = heard ? heard.p : null;
  if (!heard) return;
  const h = heard;
  heard = null;
  try { h.src.stop(); } catch {}
  unlight();
}
const unlight = () => { for (const b of document.querySelectorAll('.chip.playing')) b.classList.remove('playing'); };
document.addEventListener('pointerdown', hush, true);
document.addEventListener('keydown', hush, true);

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
  if (playing) { abs = Math.floor(heardStep()); col = abs % steps; }
  g.textBaseline = 'middle';
  for (const { t, y, h } of rows) {
    const thin = ev && ev.thin && ev.thin[t.id], off = !enabled(t) || t.mute, resting = !!ev && ev.off.has(t.id) && !thin;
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
    t.sounds.slice(0, 4).forEach((c, i) => { g.fillStyle = hue(c.phrase); g.fillRect(i * 13, y + h / 2 + 4, 10, 6); });
    g.fillStyle = '#8E97A8'; g.font = '11px Inter, system-ui, sans-serif';
    if (off) g.fillText('off', t.sounds.length * 13 + 2, y + h / 2 + 7);
    else if (!t.sounds.length && bank.length) { g.fillText('hold a', 0, y + h / 2 + 8); g.fillText('note', 0, y + h / 2 + 20); }
        // cells
    const all = (thin || t.cells).map((c, s) => [s, c]).filter((x) => x[1]);
    for (const [n, c] of t.once) if (n >= abs && n - (abs - col) < steps && n - (abs - col) >= 0) all.push([n % steps, c, true]);
    let lo = 0, hi = 4;
    if (!t.drum) for (const [, c] of all) for (const d of c.degs || [c.deg]) { lo = Math.min(lo, d); hi = Math.max(hi, d); }
    for (const [s, c, once] of all) {
      const x = x0 + s * cw + 1.5, lit = s === col && !off, dim = off ? 0.25 : resting && !once ? 0.3 : 1;
      g.globalAlpha = dim;
      const colour = (cut) => (lit ? '#FFFFFF' : cut ? hue(cut.phrase) : '#8E97A8');
      if (t.drum) {
        const bh = Math.max(3, c.v * (h - 4));
        g.fillStyle = colour(c.cut || t.sounds[0]);
        g.fillRect(x, y + h - 2 - bh, Math.max(2, cw - 3), bh);
      } else {
        (c.degs || [c.deg]).forEach((d, i) => {
          const cy = y + h - 5 - ((d - lo) / Math.max(1, hi - lo)) * (h - 10);
          g.globalAlpha = dim * (0.35 + 0.65 * c.v);
          g.fillStyle = colour(c.cut || t.sounds[0]);
          g.fillRect(x, cy - 3, Math.max(3, Math.min(c.len, steps - s) * cw - 3), 6);
          if (c.scoop || c.fall) { g.fillStyle = '#FFD479'; g.fillRect(c.scoop ? x : x + c.len * cw - 6, cy - 5, 3, 3); } // a bend
        });
        g.globalAlpha = dim;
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
  // a silence left for you: marked from one loop before it starts
  if (ev && ev.gap && abs >= ev.gap.from - steps && abs < ev.gap.to) {
    const gx = x0 + (ev.gap.from % steps) * cw, gw = (ev.gap.to - ev.gap.from) * cw;
    g.fillStyle = 'rgba(79, 208, 138, 0.13)'; g.fillRect(gx, 0, gw, layout.h);
    g.strokeStyle = '#4FD08A'; g.lineWidth = 2; g.strokeRect(gx + 1, 1, gw - 2, layout.h - 2);
  }
}
grid.addEventListener('click', (e) => {
  if (!layout) return;
  const r = grid.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  const row = layout.rows.find((q) => y >= q.y - GAP / 2 && y < q.y + q.h + GAP / 2);
  if (!row || !bank.length) return;
  const t = row.t;
  if (x < LABEL) {
    togglePart(t);
  } else if (x > layout.w - DICE) {
    later(() => {
      if (!bank.length) return;
      cast(t, pool(), true); write(t); soon(t);
      say(t.sounds.length ? `You re-rolled the ${t.name.toLowerCase()}: now ${num(t.sounds[0].phrase)}, with a new pattern.` : NO_CHORD);
      renderBank();
    });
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
        S[c.key] = i;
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
      S[s.key] = !S[s.key];
      if (s.key === 'bends' && S.bends && bank.length) write(T.lead);
      if (T[s.key] && S[s.key]) soon(T[s.key]);
      renderControls();
    };
    return b;
  }));
}
function resize() {
  const was = steps;
  if (was !== 16 * (S.bars + 1)) { cancel(); history.length = 0; } // events and remembered loops are measured in the old length
  steps = 16 * (S.bars + 1);
  if (was === steps || !bank.length) return;
  for (const t of TRACKS) { t.cells = steps > was ? [...t.cells, ...t.cells.map((c) => c && { ...c })] : t.cells.slice(0, steps); t.once.clear(); }
  harmony = { ...harmony, seg: steps / harmony.prog.length };
  nextStep = nextStep % steps; // keep the playhead where it is in the bar
}
function renderTransport() {
  $('play').dataset.state = playing ? 'on' : 'off';
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('play').disabled = !bank.length;
  $('panel').classList.toggle('idle', !playing);
  $('mic').classList.toggle('on', listening);
  $('mic').setAttribute('aria-pressed', listening);
  $('shuffle').disabled = !bank.length;
}
// How it works: the explainer page, laid over this one so that the loop goes on playing.
function about(open) {
  const f = $('aboutPage');
  if (open && !f.getAttribute('src')) {
    f.onload = () => { try { for (const a of f.contentDocument.querySelectorAll('a[href="./"]')) a.onclick = (e) => { e.preventDefault(); about(false); }; } catch {} }; // its own way back closes it
    f.src = 'about.html';
  }
  $('about').hidden = !open;
  (open ? $('closeAbout') : $('openAbout')).focus();
}
function settings(open) {
  $('sheet').hidden = $('scrim').hidden = !open;
  if (open) { renderBank(); $('closeSettings').focus(); } else $('openSettings').focus();
}
// How loud the loop is, for the bars on the front panel.
let analyser = null, spectrum = null;
function outLevels() {
  if (!io.ctx) return null;
  if (!analyser) {
    analyser = io.ctx.createAnalyser();
    analyser.fftSize = 128; analyser.smoothingTimeConstant = 0.6;
    io.master.connect(analyser);
    spectrum = new Uint8Array(analyser.frequencyBinCount);
  }
  analyser.getByteFrequencyData(spectrum);
  return spectrum;
}
// Where the loop is now, as heard: the step sounding, with its fraction.
function heardStep() {
  if (!playing || !played.length) return -1;
  const t = io.ctx.currentTime - (io.ctx.outputLatency || 0);
  let at = played[0];
  for (const p of played) if (p.t <= t) at = p;
  return at.n + Math.max(0, Math.min(0.999, (t - at.t) / stepDur()));
}
// A lamp for something on its way blinks on the beat, four times at most, the last just before it starts.
const blink = (pos, target) => { const togo = target - pos; return togo > 0 && togo <= 16 && (togo / 4) % 1 > 0.5; };
// The front panel: the ring round play is the microphone while it records,
// the bars are the loop, and each pad has a lamp: lit for what is happening,
// blinking for what is about to.
const shown = new Map(); // what each lamp, class and label was last set to: the page is only touched when one changes
const show = (key, value, apply) => { if (shown.get(key) !== value) { shown.set(key, value); apply(value); } };
const cls = (node, name, on) => show(node.id + '.' + name, !!on, (v) => node.classList.toggle(name, v));
let barsCtx = null;
let barsSize = null;
function drawBars(spec, live) {
  const c = $('outBars'), dpr = Math.min(2, devicePixelRatio || 1);
  if (!barsSize || !barsSize.w) barsSize = { w: c.clientWidth, h: c.clientHeight }; // measured again only when the window changes: see buildUI
  const { w, h } = barsSize;
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); barsCtx = c.getContext('2d'); }
  const g = barsCtx, n = 22, bw = (w + 4) / n;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.fillStyle = live ? '#FFD479' : '#3A4254';
  for (let i = 0; i < n; i++) { const bh = Math.max(3, spec ? (spec[1 + i * 2] / 255) ** 1.5 * h : 0); g.fillRect(i * bw, h - bh, bw - 4, bh); }
}
function renderPanel(open) {
  const level = open ? Math.round(Math.max(0, Math.min(1, (levelDb + 70) / 60)) * 64) * 10 : 0;
  show('ring', level, (v) => $('micRing').setAttribute('stroke-dasharray', `${v} 641`));
  show('loop', playing ? Math.round((heardStep() / steps % 1) * 128) * 5 : 0, (v) => $('loopRing').setAttribute('stroke-dasharray', `${v} 641`));
  cls($('play'), 'rec', open);
  const live = playing && !manual;
  if (playing) { drawBars(outLevels(), live); shown.delete('bars'); } else show('bars', 0, () => drawBars(null, false));
  show('hint', first || (seg && seg.active) ? 'Keep going' : 'Each one becomes part of the band.', (v) => { $('hint').textContent = v; });
  renderOrbit(open);
  const pos = heardStep();
  // record: blinking when a gap is on its way, lit while it is recording
  const rec = $('rec'), hot = !!manual || (!!seg && seg.active);
  cls(rec, 'on', open);
  cls(rec, 'hot', hot);
  cls(rec, 'next', !open && playing && !!ev && ev.name === 'stoptime' && !!ev.gap && blink(pos, ev.gap.from));
  show('rec.pressed', open, (v) => rec.setAttribute('aria-pressed', v));
  // a fill or a gap waiting for the end of the loop is still the groove
  const waiting = !!ev && (ev.name === 'stoptime' || (ev.name === 'fill' && nextStep <= ev.cutAt));
  const now = !playing ? '' : !ev || waiting ? 'groove' : ev.name;
  const next = !playing ? '' : waiting && ev.name === 'fill' ? (blink(pos, ev.cutAt) ? 'fill' : '') : planned && blink(pos, nextLoop()) ? planned.id : '';
  show('now', now, (v) => { for (const b of $('events').children) { b.classList.toggle('on', b.dataset.id === v); b.setAttribute('aria-pressed', b.dataset.id === v); } });
  show('next', next === now ? '' : next, (v) => { for (const b of $('events').children) b.classList.toggle('next', b.dataset.id === v); });
  cls($('style'), 'next', playing && !!nextStyle && blink(pos, nextLoop()));
}
// The bank round the play button (orbit.js), and the tip that is there until it has a sound in it.
let lastOpen = false;
const usedNow = new Set();
function drawOrbit(open) {
  const t = io.ctx ? io.ctx.currentTime - (io.ctx.outputLatency || 0) : 0;
  return orbit.draw({ bank, used: usedNow, t, open, hot: !!seg && seg.active, level: Math.max(0, Math.min(1, (levelDb + 62) / 50)), aud: heard && { p: heard.p, t: io.ctx.currentTime - heard.t0 } });
}
function renderOrbit(open) {
  usedNow.clear();
  for (const x of TRACKS) if (live(x)) for (const c of x.sounds) usedNow.add(c.phrase);
  turning = drawOrbit(open);
  show('intro', !bank.length, (v) => { $('intro').hidden = !v; $('outBars').hidden = v; });
}
// A part switched off or on: from its row on the grid, or its dot on the front panel.
function togglePart(t) {
  if (t.drum) t.mute = !t.mute; else { S[t.id] = !S[t.id]; renderControls(); }
}
// A tap on a ring: that recording is heard by itself (a tap anywhere stops it: see hush).
function tapOrbit(e) {
  const r = $('orbit').getBoundingClientRect(), p = orbit.at(e.clientX - r.left, e.clientY - r.top);
  if (p && stopped !== p) audition(p);
}
// Change everything but the sounds and the settings: new chords, a new sound
// and a new pattern for every part, and whatever it happens to be doing.
function shuffle() {
  if (!bank.length) return;
  cancel();
  planned = null;
  newHarmony();
  for (const t of TRACKS) { cast(t, pool(), true); write(t); t.once.clear(); }
  history.length = 0;
  say('Everything shuffled.');
  if (playing && chance(0.6)) { // straight into one of the events
    for (const e of mix(EVENTS.filter((x) => x.ok ? x.ok() : true))) { e.run(true); if (ev) break; }
  }
  renderBank();
}
// Back to how it was when the page opened: no sounds, the settings as they come, recording the first sound.
function reset() {
  if (manual) record(false);
  while (bank.length) remove(bank[0], true);
  clearTimeout(firstTimer);
  first = null;
  Object.assign(S, DEFAULTS);
  STYLE = STYLES[0]; homeBpm = DEFAULTS.bpm; nextStyle = null; renderStyle();
  tempoTouched = false; selected = null; floorDb = -60; lastEvent = '';
  for (const t of TRACKS) t.mute = false;
  resize();
  resetIds();
  if (seg) seg.reset();
  $('news').replaceChildren();
  setTempo(S.bpm);
  renderControls(); renderBank(); renderTransport();
  if (!listening && $('start').hidden) listen(true);
}
function buildUI() {
  $('rec').onclick = () => { if (!manual) record(true); }; // it lets go by itself
  $('startBtn').onclick = async () => {
    await listen(true); // straight away it is listening for the first sound
    if (listening) $('start').hidden = true;
    else $('startMsg').textContent = lastSaid + ' Tap to try again.';
  };
  $('styleMenu').replaceChildren(...STYLES.map((st) => { const o = el('option', '', st.label); o.value = st.id; return o; }));
  $('styleMenu').onchange = (e) => { const st = STYLES.find((x) => x.id === e.target.value); if (st && st !== STYLE) setStyle(st); };
  $('shuffle').onclick = shuffle;
  $('reset').onclick = reset;
  $('openSettings').onclick = () => settings(true);
  $('closeSettings').onclick = $('scrim').onclick = () => settings(false);
  addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; if (!$('about').hidden) about(false); else if (!$('sheet').hidden) settings(false); });
  $('openAbout').onclick = (e) => { e.preventDefault(); about(true); };
  $('closeAbout').onclick = () => about(false);
  $('mic').onclick = () => listen(!listening);
  $('micSelect').onchange = async (e) => { try { await io.useMic(e.target.value); } catch (err) { say('Could not open that microphone: ' + err.message); } renderMics(); };
  $('tape').onclick = toggleTape;
  $('tapeSave').onclick = saveTape;
  $('play').onclick = () => (playing ? stop() : play());
  $('tempo').oninput = (e) => { tempoTouched = true; setTempo(+e.target.value); };
  $('slower').onclick = () => { tempoTouched = true; setTempo(S.bpm - 4); };
  $('faster').onclick = () => { tempoTouched = true; setTempo(S.bpm + 4); };
  setTempo(S.bpm);
  $('newBeat').onclick = () => later(newBeat);
  $('change').onclick = () => later(change);
  $('events').replaceChildren(...[{ id: 'groove', label: 'Groove', what: 'The plain loop, with nothing special going on', run() { cancel(); say('Back to the groove.'); } }, ...EVENTS].map((e) => {
    const b = el('button', 'pad');
    b.append(el('i', 'led'), el('span', '', e.label));
    b.dataset.id = e.id;
    b.title = e.what;
    b.onclick = () => { if (!bank.length || !playing) return; planned = null; const no = e.run(true); if (no) say(no); };
    return b;
  }));
  $('orbit').addEventListener('pointerdown', tapOrbit);
  addEventListener('resize', () => { barsSize = null; });
  $('pickedPlay').onclick = () => { if (selected && stopped !== selected) audition(selected); renderBank(); };
  $('pickedDelete').onclick = () => { if (selected) { say(`Sound ${selected.id} thrown away.`); remove(selected); } };
  renderControls(); renderStyle(); renderTransport(); renderBank(); renderKey();
}
// Thirty times a second is plenty for lamps and level bars; with nothing playing and nothing being recorded there is nothing to draw.
let frames = 0;
// The rings are drawn at every frame the screen gives while something in them is moving, so that they
// turn smoothly; everything else, which changes with the beat or slower, at every other frame.
let turning = false;
function frame() {
  requestAnimationFrame(frame);
  if (frames++ % 2) { if (turning && !document.hidden) turning = drawOrbit(lastOpen); return; }
  // is it taking in sound right now?
  const now = io.ctx ? io.ctx.currentTime : 0, open = listening && (openAt(now) || (!!seg && seg.active));
  lastOpen = open;
  renderPanel(open);
  if ($('sheet').hidden) return;
  $('level').style.width = Math.max(0, Math.min(1, (levelDb + 70) / 60)) * 100 + '%';
  cls($('level'), 'loud', levelDb > threshold());
  cls($('mic'), 'hearing', !!seg && seg.active);
  const state = !listening ? 'off' : open ? 'open' : 'shut';
  show('strip', state, (v) => { $('strip').dataset.state = v; });
  show('micLabel', { off: 'Mic is off', open: 'Recording', shut: playing ? 'Waiting for a gap' : 'Waiting for Record' }[state], (v) => { $('micLabel').textContent = v; });
  show('pickedPlay', heard && heard.p === selected ? 'Stop' : 'Hear it', (v) => { $('pickedPlay').textContent = v; });
  draw();
}
buildUI();
frame();
window.looper = { bank, S, TRACKS, T, get io() { return io; }, get floor() { return floorDb; }, change, history, add: take, hear: onPhrase, sustain, STYLES, setStyle, get style() { return STYLE.id; }, get nextStyle() { return nextStyle && nextStyle.id; }, feed: onChunk, listen, tick, shuffle, reset, get nextTime() { return nextTime; }, get hearing() { return hearing; }, events: { ...Object.fromEntries(EVENTS.map((e) => [e.id, e.run])), stoptime: stopTime }, get planned() { return planned && planned.id; }, get pos() { return heardStep(); }, get ev() { return ev; }, get step() { return nextStep; }, get steps() { return steps; }, get harmony() { return harmony; } }; // for poking at from the console
