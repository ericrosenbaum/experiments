// Pattern generators for the looper. Pure functions, no audio: they return
// arrays of cells (one slot per sixteenth note, null where nothing plays).
//
// A cell is { v, len, deg?, degs?, scoop?, fall? }:
//   v     loudness, 0..1 (this is where accents and ghost notes live)
//   len   length in steps
//   deg   scale degree for bass and melody (0 is the key note, 7-note scales
//         reach the octave at 7, 5-note scales at 5); degs is a chord
//   scoop, fall   pitch bends in semitones
const rnd = () => Math.random();
const any = (a) => a[Math.floor(rnd() * a.length)];
const chance = (p) => rnd() < p;

export const SCALES = {
  'Minor 5': [0, 3, 5, 7, 10],
  'Major 5': [0, 2, 4, 7, 9],
  Minor: [0, 2, 3, 5, 7, 8, 10],
  Major: [0, 2, 4, 5, 7, 9, 11],
  Dorian: [0, 2, 3, 5, 7, 9, 10],
};
export function degToSemis(scale, deg) {
  const n = scale.length, o = Math.floor(deg / n);
  return scale[((deg % n) + n) % n] + 12 * o;
}
export function semisToDeg(scale, semis) {
  let best = 0, err = Infinity;
  for (let d = -2 * scale.length; d <= 3 * scale.length; d++) {
    const e = Math.abs(degToSemis(scale, d) - semis);
    if (e < err) { err = e; best = d; }
  }
  return best;
}

// ---------- harmony: one chord root per stretch of the loop ----------
const PROGS7 = [[0, 5, 3, 4], [0, 3, 4, 0], [0, 6, 5, 6], [0, 0, 3, 4], [0, 2, 3, 4], [0, 5], [0, 3], [0, 4]];
const PROGS5 = [[0, 3, 2, 3], [0, 0, 2, 3], [0, 4, 3, 0], [0, 3], [0, 2], [0, 4]];
export function genHarmony(steps, scaleLen) {
  let prog = any(scaleLen === 5 ? PROGS5 : PROGS7);
  if (steps === 16 && prog.length === 4 && chance(0.5)) prog = prog.slice(0, 2);
  return { prog, seg: steps / prog.length };
}
export const rootAt = (h, step) => h.prog[Math.floor(step / h.seg) % h.prog.length];
const triad = (root) => [root, root + 2, root + 4];
// the chord tone nearest to a degree
function toChord(deg, root, n) {
  let best = deg, err = Infinity;
  for (let o = -1; o <= 2; o++) for (const t of triad(root)) {
    const d = t + o * n;
    if (Math.abs(d - deg) < err) { err = Math.abs(d - deg); best = d; }
  }
  return best;
}

const empty = (steps) => new Array(steps).fill(null);
// Write one bar's worth of hits into each bar, calling vary(bar) for changes.
function bars(steps, make) {
  const cells = empty(steps);
  for (let b = 0; b < steps / 16; b++) for (const [s, cell] of make(b)) if (s >= 0 && s < 16) cells[b * 16 + s] = cell;
  return cells;
}

// ---------- drums ----------
// o = { density: 0..2, dynamics: 0 flat | 1 accents | 2 funky }
export function genKick(steps, o) {
  const style = any(['four', 'pocket', 'pocket', 'broken']);
  const main = style === 'four' ? [0, 4, 8, 12] : style === 'pocket' ? [0, chance(0.5) ? 8 : 10] : [0, 6, 10];
  const extra = [3, 6, 7, 11, 14, 15].filter((s) => !main.includes(s) && chance([0.08, 0.2, 0.36][o.density]));
  return bars(steps, (b) => {
    const hits = new Map(main.map((s) => [s, { v: o.dynamics ? (s === 0 ? 1 : 0.88) : 0.9, len: 2 }]));
    for (const s of extra) hits.set(s, { v: o.dynamics ? 0.66 : 0.9, len: 2 });
    if (b > 0 && chance(0.5)) { const s = any([7, 11, 14, 15]); hits.has(s) ? hits.delete(s) : hits.set(s, { v: 0.7, len: 2 }); } // bar two differs a little
    if (o.dynamics === 2) for (const s of [...hits.keys()]) if (s > 1 && !hits.has(s - 1) && chance(0.2)) hits.set(s - 1, { v: 0.3, len: 1 }); // a ghost just before
    return hits;
  });
}
export function genSnare(steps, o) {
  const push = o.density > 0 && chance(0.4) ? any([7, 10, 15]) : null;
  return bars(steps, (b) => {
    const hits = new Map([[4, { v: 0.95, len: 2 }], [12, { v: 1, len: 2 }]]);
    if (push != null && (b > 0 || chance(0.5))) hits.set(push, { v: o.dynamics ? 0.6 : 0.9, len: 1 });
    // ghost notes: very quiet hits on the in-between sixteenths
    if (o.dynamics) for (const s of [1, 3, 5, 7, 9, 11, 13, 15]) if (!hits.has(s) && chance(o.dynamics === 2 ? 0.24 : 0.07)) hits.set(s, { v: 0.16 + rnd() * 0.16, len: 1 });
    return hits;
  });
}
export function genHat(steps, o) {
  const every = o.density === 0 ? any([4, 'off']) : o.density === 1 ? 2 : any([1, 1, 2]);
  const accents = any([[0, 3, 6, 10, 12], [0, 3, 6, 8, 11, 14], [2, 6, 10, 14], [0, 4, 7, 10, 12]]); // displaced accents for "funky"
  const skip = o.dynamics === 2 ? [any([1, 5, 9, 13]), any([3, 7, 11, 15])] : [];
  return bars(steps, () => {
    const hits = new Map();
    for (let s = 0; s < 16; s++) {
      if (every === 'off' ? s % 4 !== 2 : s % every !== 0) continue;
      if (every === 1 && skip.includes(s)) continue;
      let v = 0.7;
      if (o.dynamics === 1) v = s % 4 === 0 ? 0.85 : s % 2 === 0 ? 0.55 : 0.32;
      if (o.dynamics === 2) v = accents.includes(s) ? 0.9 : 0.24 + rnd() * 0.2;
      hits.set(s, { v, len: 1 });
    }
    if (every !== 1 && o.density > 0 && chance(0.5)) hits.set(any([7, 13, 15]), { v: o.dynamics ? 0.3 : 0.7, len: 1 }); // one doubled sixteenth
    return hits;
  });
}

// ---------- bass, chords, melody ----------
const BASS = [[[0, 8], [0, 10], [0]], [[0, 6, 8], [0, 3, 8, 11], [0, 6, 10], [0, 8, 14]], [[0, 3, 6, 8, 11, 14], [0, 2, 4, 6, 8, 10, 12, 14], [0, 3, 6, 10, 12, 14]]];
export function genBass(steps, o, h, n) {
  const rhythm = any(BASS[o.density]), cells = empty(steps);
  for (let b = 0; b < steps / 16; b++) rhythm.forEach((s, i) => {
    const at = b * 16 + s, root = rootAt(h, at), next = i + 1 < rhythm.length ? rhythm[i + 1] : 16;
    let deg = root;
    if (i > 0 && chance(0.22)) deg = any([root + n, root + (n === 5 ? 3 : 4)]); // octave or fifth
    cells[at] = { v: o.dynamics ? (s % 8 === 0 ? 1 : s % 2 ? 0.6 : 0.78) : 0.9, len: Math.min(3, next - s), deg };
  });
  return cells;
}
const STABS = [[[0], [0, 10], [4, 12]], [[0, 6], [0, 3, 6], [2, 6, 10, 14], [0, 6, 12]], [[0, 3, 6, 10, 12], [2, 5, 8, 11, 14], [0, 2, 6, 8, 10, 14]]];
// Chord shapes, as scale steps above the root, by number of notes. In a
// seven-note scale: fifths and shells, triads (plain, open, suspended,
// rootless), sevenths, sixths, added ninths, stacked fourths, ninths; and
// clusters of neighbouring notes. Five-note scales get shapes of their own.
const SHAPES7 = {
  2: [[0, 4], [0, 2], [2, 6], [0, 7]],
  3: [[0, 2, 4], [0, 2, 4], [0, 4, 9], [0, 1, 4], [0, 3, 4], [2, 4, 6], [0, 4, 6]],
  4: [[0, 2, 4, 6], [0, 2, 4, 8], [0, 2, 4, 5], [0, 3, 6, 9], [0, 4, 6, 9]],
  5: [[0, 2, 4, 6, 8], [0, 3, 6, 9, 11], [0, 4, 6, 8, 9]],
  cluster: [[0, 1, 2], [0, 1, 2, 3], [1, 2, 3], [0, 1, 4, 5]],
};
const SHAPES5 = {
  2: [[0, 2], [0, 3], [0, 5]],
  3: [[0, 2, 4], [0, 2, 3], [0, 3, 5], [0, 1, 3]],
  4: [[0, 2, 3, 5], [0, 1, 2, 4], [0, 2, 4, 7]],
  5: [[0, 1, 2, 3, 4], [0, 2, 4, 5, 7]],
  cluster: [[0, 1, 2], [0, 1, 2, 3]],
};
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
// A shape on a root, in whichever inversion and octave sits closest to the
// chord before it, so the notes move as little as they can from chord to chord.
function voicing(shape, root, n, prev) {
  const aim = prev ? mean(prev) : 3;
  let best = null, err = Infinity;
  for (let inv = 0; inv < shape.length; inv++) for (const o of [-1, 0, 1]) {
    const v = shape.map((d, i) => root + d + (i < inv ? n : 0) + o * n).sort((x, y) => x - y);
    const e = Math.abs(mean(v) - aim) + (prev ? 0 : rnd() * 2);
    if (e < err) { err = e; best = v; }
  }
  return best;
}
// Chords: a rhythm of stabs, each one a voicing. A pattern has a main shape
// (two to five notes, now and then a cluster) and a second colour; from hit
// to hit the voicing loses its bottom or top note, turns over, takes the
// other colour or gains a note. Some patterns roll their chords like a strum.
export function genChords(steps, o, h, n) {
  const rhythm = any(STABS[o.density]), cells = empty(steps), long = chance(0.4), S = n === 5 ? SHAPES5 : SHAPES7;
  const main = chance(0.15) ? any(S.cluster) : any(S[any([2, 3, 3, 3, 4, 4, 5])]), other = any(S[any([2, 3, 4])]);
  const roll = chance(0.3) ? any([0.012, 0.02, 0.035]) : 0;
  const base = new Map(); // one voicing per chord of the progression
  let prev = null;
  for (let b = 0; b < steps / 16; b++) rhythm.forEach((s, i) => {
    const at = b * 16 + s, root = rootAt(h, at), next = i + 1 < rhythm.length ? rhythm[i + 1] : 16;
    if (!base.has(root)) base.set(root, voicing(main, root, n, prev));
    const v = prev = base.get(root), r = i > 0 || b > 0 ? rnd() : 1;
    let degs = v;
    if (r < 0.14) degs = v.slice(1); // without its lowest note
    else if (r < 0.26) degs = v.slice(0, -1); // without its highest
    else if (r < 0.38) degs = [...v.slice(1), v[0] + n]; // turned over: the bottom note goes on top
    else if (r < 0.48) degs = voicing(other, root, n, v); // the other colour
    else if (r < 0.55) degs = [...v, v[v.length - 1] + 2]; // one more note on top
    if (degs.length < 2) degs = v;
    const cell = { v: o.dynamics ? (i === 0 ? 0.85 : 0.42 + rnd() * 0.3) : 0.65, len: Math.min(long ? 6 : 2, next - s), degs };
    if (roll && chance(0.7)) cell.roll = roll;
    cells[at] = cell;
  });
  return cells;
}

// ---------- the melody ----------
// A melody is made from a motif: a few notes of different lengths, with a shape. The loop is cut into
// two or four segments, and each holds the motif, a variation of it, a second idea, or nothing at all.
// How each style writes one:
//   span    the length of a segment, in steps
//   notes   how many notes the motif has, at each density
//   lens    the lengths its notes are taken from (in steps)
//   gap     the chance of a short rest after a note of the motif
//   starts  where in its segment the motif may begin
//   forms   what each segment holds: A the motif, a a variation of it, B a second idea, b a variation of that, - nothing
//   lo, hi  the degrees it stays between (n is added to hi)
const TUNES = {
  plain: { span: [8, 8, 16], notes: [[2, 3], [3, 4, 5], [4, 5, 6]], lens: [1, 1, 2, 2, 2, 3, 4], gap: 0.25, starts: [0, 0, 0, 2],
    forms: { 1: ['A'], 2: ['Aa', 'Aa', 'AB', 'A-'], 4: ['AaAB', 'AaAb', 'ABAb', 'A-a-', 'AaB-', 'A-aB', 'AAaB'] }, lo: -2, hi: 3 },
  // a short hook, a long rest, and an answer that ends on a long note falling away
  dubstep: { span: [16], notes: [[2, 3], [2, 3, 4], [3, 4, 5]], lens: [1, 1, 2, 3, 3, 6], gap: 0.3, starts: [0, 0, 6, 10],
    forms: { 1: ['A'], 2: ['Aa', 'A-', 'AB', 'Aa'] }, lo: 0, hi: 2, vel: [0.95, 0.7], fall: [-12, -12, -24] },
  // a few notes thrown into the echo, off the beat, and then room
  dub: { span: [16], notes: [[2, 3], [2, 3, 4], [3, 4, 5]], lens: [1, 1, 2, 2, 3], gap: 0.35, starts: [0, 1, 2, 8, 10],
    forms: { 1: ['A'], 2: ['A-', 'Aa', 'A-', 'AB'] }, lo: 0, hi: 2, vel: [0.9, 0.7], more: { echo: 0.8 } },
  // slow: long notes of unequal length, with silences
  ambient: { span: [16], notes: [[1, 2], [2, 3], [2, 3, 4]], lens: [3, 4, 4, 6, 8, 10], gap: 0.35, starts: [0, 0, 2, 4],
    forms: { 1: ['A'], 2: ['Aa', 'AB', 'A-', 'Aa'] }, lo: 1, hi: 4, vel: [0.72, 0.66], scoop: 0.4, max: 10 },
};
// A motif: [{ s, len, move }], each note's place in the segment, its length, and how far it is from the note before, in degrees.
function motif(k, T, span) {
  const notes = [];
  let s = any(T.starts), dir = any([1, 1, -1]);
  for (let i = 0; i < k && s < span; i++) {
    const len = Math.min(any(T.lens), span - s);
    if (i === Math.ceil(k / 2)) dir = -dir; // up and then down, or down and then up
    const move = i === 0 ? 0 : chance(0.15) ? 0 : chance(0.2) ? dir * any([3, 4]) : dir * any([1, 1, 2]); // mostly by step, now and then a leap or the same note again
    notes.push({ s, len, move });
    s += len + (chance(T.gap) ? any([1, 2, 2]) : 0);
  }
  return notes;
}
// The motif again, changed in one way.
function varied(m, span) {
  const v = m.map((x) => ({ ...x })), last = v[v.length - 1];
  const how = any(['tail', 'tail', 'turn', 'short', 'long', 'late', 'split', 'same']);
  if (how === 'tail') { last.move = -last.move || any([-2, 2]); if (v.length > 2) v[v.length - 2].move += any([-1, 1]); } // it ends somewhere else
  else if (how === 'turn') v.forEach((x) => { x.move = -x.move; }); // upside down
  else if (how === 'short' && v.length > 2) v.pop(); // its last note left out
  else if (how === 'long') last.len = Math.max(last.len, Math.min(8, span - last.s)); // its last note held
  else if (how === 'late' && last.s + last.len + 2 <= span) v.forEach((x) => { x.s += 2; }); // an eighth later
  else if (how === 'split' && v[0].len >= 2) { const h = Math.floor(v[0].len / 2); v.splice(1, 0, { s: v[0].s + h, len: v[0].len - h, move: 0 }); v[0].len = h; } // its first note struck twice
  return v;
}
function tune(kind, steps, o, h, n, bends) {
  const T = TUNES[kind], span = Math.min(steps, any(T.span)), segs = steps / span, form = any(T.forms[segs] || T.forms[2]);
  const k = any(T.notes[o.density]), A = motif(k, T, span), B = motif(Math.max(2, k + any([-1, 0, 1])), T, span);
  const lo = T.lo, hi = n + T.hi, home = toChord(any([0, 2, 4, n]), h.prog[0], n), other = home + any([-2, 2, 3]);
  const cells = empty(steps), [strong, weak] = T.vel || [0.92, 0.6];
  let lastAt = -1;
  [...form].forEach((f, g) => {
    if (f === '-') return;
    const idea = f === 'A' ? A : f === 'B' ? B : varied(f === 'a' ? A : B, span);
    let deg = (f === 'A' || f === 'a' ? home : other) + (f === 'a' || f === 'b' ? any([0, 0, 1, -1, 2]) : 0); // a variation may start a step or two away
    idea.forEach((x, i) => {
      const at = g * span + x.s;
      if (at >= steps) return;
      deg += x.move;
      if (deg < lo || deg > hi) deg -= 2 * x.move; // turn round at the edges of its range
      deg = Math.max(lo, Math.min(hi, deg));
      if (x.s % 4 === 0 && x.len >= 2) deg = toChord(deg, rootAt(h, at), n); // a long note on a beat belongs to the chord
      const cell = { v: o.dynamics ? (i === 0 ? strong : x.s % 4 === 0 ? (strong + weak) / 2 + 0.05 : x.s % 2 === 0 ? (strong + weak) / 2 : weak) : 0.85, len: Math.min(x.len, T.max || 6), deg, ...T.more };
      if (bends && x.len >= 2 && chance(T.scoop || 0.15)) cell.scoop = any([-1, -2, -2, 2]);
      cells[at] = cell;
      lastAt = Math.max(lastAt, at);
    });
  });
  if (lastAt >= 0) { // the last note comes home, and may fall away
    const c = cells[lastAt];
    c.deg = toChord(c.deg, rootAt(h, 0), n);
    c.len = Math.max(c.len, Math.min(T.max || 6, 4, steps - lastAt));
    if (bends && chance(T.fall ? 0.8 : 0.4)) c.fall = any(T.fall || [-3, -5, -12]);
  }
  return cells;
}
export function genLead(steps, o, h, n, bends) { return tune('plain', steps, o, h, n, bends); }

// A sung tune ([{ t, dur, midi }]) laid onto the grid: its rhythm stretched
// to the nearest sensible length, its notes moved onto the scale.
export function leadFromTune(tune, steps, stepDur, keyMidi, scale) {
  const t0 = tune[0].t, total = tune[tune.length - 1].t + tune[tune.length - 1].dur - t0;
  let f = 1;
  while ((total * f) / stepDur > steps) f /= 2;
  while ((total * f) / stepDur < 6) f *= 2;
  const span = Math.min(steps, Math.max(8, Math.ceil((total * f) / stepDur / 8) * 8)); // repeats every half bar, bar or two
  const degs = tune.map((nt) => semisToDeg(scale, nt.midi - keyMidi));
  const mid = [...degs].sort((a, b) => a - b)[degs.length >> 1];
  const shift = Math.round((2 - mid) / scale.length) * scale.length; // keep it around the middle of the range
  const cells = empty(steps);
  tune.forEach((nt, i) => {
    const s = Math.round(((nt.t - t0) * f) / stepDur);
    if (s >= span || cells[s]) return;
    const cell = { v: s % 4 === 0 ? 0.9 : 0.72, len: Math.max(1, Math.min(6, Math.round((nt.dur * f) / stepDur))), deg: degs[i] + shift };
    for (let at = s; at < steps; at += span) cells[at] = { ...cell };
  });
  return cells;
}

// ---------- styles ----------
// Each style writes its own patterns. Beyond the usual fields a cell may carry
//   wub   the bass wobbles: its filter opens and shuts once every `wub` steps
//   echo, verb   how much of this note goes to the echo and to the hall
// (see fx.js, and sound() in looper.js).
const S7 = (n) => (n === 5 ? SHAPES5 : SHAPES7);
const hit = (v, len = 1, more) => ({ v, len, ...more });
const perChord = (steps, h, make) => { // one cell at the start of each chord of the progression
  const cells = empty(steps);
  for (let s = 0; s < steps; s += h.seg) cells[s] = make(rootAt(h, s), s);
  return cells;
};
export const STYLE_GEN = {
  // Dubstep: half-time drums (the snare on the third beat), a bass of long notes that wobble at changing speeds and dive.
  dubstep: {
    kick(steps) {
      const extra = any([[], [10], [11], [14], [6, 10]]);
      return bars(steps, (b) => new Map([[0, hit(1, 2)], ...(b % 2 && chance(0.5) ? any([[3], [6], [10, 11]]) : extra).map((s) => [s, hit(0.8, 2)])]));
    },
    snare(steps, o) {
      return bars(steps, () => {
        const m = new Map([[8, hit(1, 3)]]);
        if (o.density > 0 && chance(0.35)) m.set(15, hit(0.4));
        if (o.dynamics && chance(0.3)) m.set(any([5, 7, 11]), hit(0.22));
        return m;
      });
    },
    hat(steps) {
      const kind = any(['eighths', 'offbeats', 'threes']), roll = chance(0.5);
      return bars(steps, (b) => {
        const m = new Map();
        if (kind === 'eighths') for (let s = 0; s < 16; s += 2) m.set(s, hit(s % 4 === 2 ? 0.7 : 0.35));
        else for (const s of kind === 'offbeats' ? [2, 6, 10, 14] : [0, 3, 6, 8, 11, 14]) m.set(s, hit(0.55));
        if (roll && b === steps / 16 - 1) for (let s = 12; s < 16; s++) m.set(s, hit(0.3 + 0.15 * (s - 12), 1, { then: { v: 0.3 } }));
        return m;
      });
    },
    bass(steps, o, h, n) {
      const shape = any([[[0, 8], [8, 8]], [[0, 6], [6, 2], [8, 8]], [[0, 4], [4, 4], [8, 6], [14, 2]], [[0, 8], [8, 4], [12, 4]], [[0, 3], [3, 3], [6, 2], [8, 8]]]);
      const cells = empty(steps);
      for (let b = 0; b < steps / 16; b++) shape.forEach(([s, len], i) => {
        const root = rootAt(h, b * 16 + s), last = i === shape.length - 1;
        const cell = { v: 1, len, deg: i > 0 && chance(0.3) ? any([root + n, root + 1, root + 4]) : root, wub: any([4, 2, 2, 1, 4 / 3, 8]) };
        if (last && chance(0.45)) cell.fall = any([-12, -24]); // the dive
        else if (chance(0.12)) cell.scoop = -12;
        cells[b * 16 + s] = cell;
      });
      return cells;
    },
    chord(steps, o, h, n) {
      const where = any([[4], [14], [4, 14], [6]]), shape = any(S7(n)[3]);
      let prev = null;
      return bars(steps, (b) => new Map(where.map((s) => [s, hit(0.6, 1, { degs: (prev = voicing(shape, rootAt(h, b * 16 + s), n, prev)) })])));
    },
    lead(steps, o, h, n, bends) { return tune('dubstep', steps, o, h, n, bends); },
  },
  // Dub: reggae. The kick and rim land together on the third beat, the chords chop the off-beats, the bass
  // plays a short tune and then leaves room, and a few notes of melody are thrown into the echo.
  dub: {
    kick(steps) {
      const steppers = chance(0.25);
      return bars(steps, () => new Map(steppers ? [0, 4, 8, 12].map((s) => [s, hit(0.85, 2)]) : [[8, hit(1, 3)], ...(chance(0.3) ? [[15, hit(0.5)]] : [])]));
    },
    snare(steps) {
      const ghost = chance(0.6) ? any([6, 7, 14, 15]) : -1;
      return bars(steps, (b) => new Map([[8, hit(0.85, 2)], ...(ghost >= 0 && (b > 0 || chance(0.5)) ? [[ghost, hit(0.35)]] : [])]));
    },
    hat(steps) {
      const skip = chance(0.5) ? any([3, 7, 11, 15]) : -1;
      return bars(steps, () => {
        const m = new Map();
        for (let s = 0; s < 16; s += 2) m.set(s, hit(s % 4 === 2 ? 0.75 : 0.38));
        if (skip >= 0) m.set(skip, hit(0.28));
        return m;
      });
    },
    bass(steps, o, h, n) {
      const shape = any([[[0, 3], [3, 1], [4, 2], [6, 2]], [[0, 2], [3, 1], [4, 2], [7, 1], [8, 2]], [[0, 4], [6, 2], [8, 2], [10, 2]], [[0, 2], [2, 2], [4, 3]], [[0, 3], [3, 3], [6, 2], [10, 2]]]);
      const moves = shape.map((_, i) => (i === 0 ? 0 : any([0, 2, 4, 4, -3, n])));
      const cells = empty(steps);
      for (let b = 0; b < steps / 16; b++) shape.forEach(([s, len], i) => { cells[b * 16 + s] = hit(i === 0 ? 1 : 0.85, len, { deg: rootAt(h, b * 16 + s) + moves[i] }); });
      return cells;
    },
    chord(steps, o, h, n) {
      const twice = chance(0.35), shape = any(S7(n)[3]);
      let prev = null;
      return bars(steps, (b) => {
        const m = new Map();
        for (const s of [4, 12]) {
          const degs = prev = voicing(shape, rootAt(h, b * 16 + s), n, prev);
          m.set(s, hit(0.7, 1, { degs }));
          if (twice) m.set(s + 1, hit(0.45, 1, { degs }));
        }
        if (b === steps / 16 - 1 && chance(0.6)) m.get(12).echo = 0.7; // the last chop is thrown into the echo
        return m;
      });
    },
    lead(steps, o, h, n, bends) { return tune('dub', steps, o, h, n, bends); },
  },
  // Ambient: no beat to speak of. Soft irregular ticks in a figure that repeats, long chords and bass notes
  // that swell in, and a slow melody up high.
  ambient: {
    kick(steps) { const cells = empty(steps); if (steps > 16 || chance(0.5)) cells[0] = hit(0.45, 4); return cells; },
    snare(steps) {
      const where = any([[3, 10], [6, 11, 14], [5, 14], [10]]), vs = where.map(() => 0.2 + rnd() * 0.12);
      return bars(steps, () => new Map(where.map((s, i) => [s, hit(vs[i], 2)])));
    },
    hat(steps) {
      const groups = any([[3, 3, 2, 3, 3, 2], [2, 3, 2, 3, 3, 3], [3, 2, 2, 3, 2, 2, 2], [5, 3, 3, 5]]), at = [];
      let s = 0;
      for (const g of groups) { at.push([s, 0.16 + rnd() * 0.24, chance(0.25)]); s += g; }
      return bars(steps, () => new Map(at.map(([x, v, flutter]) => [x, hit(v, 1, flutter ? { then: { v: v * 0.6 } } : null)])));
    },
    bass(steps, o, h) { return perChord(steps, h, (root) => hit(0.75, Math.min(16, h.seg), { deg: root })); },
    chord(steps, o, h, n) {
      const shape = any([...S7(n)[4], ...S7(n)[5]]);
      let prev = null;
      return perChord(steps, h, (root) => hit(0.62, Math.min(16, h.seg), { degs: (prev = voicing(shape, root, n, prev)), roll: 0.09 }));
    },
    lead(steps, o, h, n, bends) { return tune('ambient', steps, o, h, n, bends); },
  },
  // Minimal: a steady pulse, a short figure of notes going round against the bar, chords repeated in a swell.
  // What changes it over time is in looper.js: the figure gains notes and slips a step at a time.
  minimal: {
    kick(steps) { const where = any([[0, 6, 12], [0, 8], [0, 6, 10]]); return bars(steps, () => new Map(where.map((s) => [s, hit(0.6, 2)]))); },
    snare(steps) { const where = any([[2, 5, 8, 11, 14], [3, 6, 10, 13], [0, 3, 6, 8, 11, 14]]); return bars(steps, () => new Map(where.map((s) => [s, hit(0.42)]))); },
    hat(steps, o) {
      const every = o.density === 2 ? 1 : 2;
      return bars(steps, () => { const m = new Map(); for (let s = 0; s < 16; s += every) m.set(s, hit([0, 6, 12].includes(s) ? 0.6 : s % 2 ? 0.2 : 0.3)); return m; });
    },
    bass(steps, o, h) {
      const cells = empty(steps), half = Math.max(4, h.seg / 2);
      for (let s = 0; s < steps; s += half) cells[s] = hit(s % h.seg === 0 ? 0.85 : 0.6, Math.min(8, half), { deg: rootAt(h, s) });
      return cells;
    },
    chord(steps, o, h, n) {
      const shape = any([...S7(n)[3], ...S7(n)[4]]), cells = empty(steps), base = new Map();
      let prev = null;
      for (let s = 0; s < steps; s += 2) {
        const root = rootAt(h, s);
        if (!base.has(root)) base.set(root, (prev = voicing(shape, root, n, prev)));
        cells[s] = hit(0.28 + 0.42 * Math.sin((Math.PI * (s % 16)) / 16), 1, { degs: base.get(root) });
      }
      return cells;
    },
    lead(steps, o, h, n) {
      const k = any([3, 4, 5, 6]), tones = [0, 2, 4, n, n + 2, n + 4, 1, n + 1], cells = empty(steps);
      let figure = tones.slice(0, 6).map((x) => [rnd(), x]).sort((a, b) => a[0] - b[0]).slice(0, k).map((x) => x[1]);
      if (chance(0.6)) figure.sort((a, b) => a - b);
      const sounding = figure.map((_, i) => i === 0 || chance(0.55)); // it starts with some of its notes missing
      for (let s = 0; s < steps; s++) if (sounding[s % k]) cells[s] = hit(s % k === 0 ? 0.8 : 0.5, 1, { deg: rootAt(h, s) + figure[s % k] });
      return cells;
    },
  },
};

// ---------- events ----------
// The cells below may also carry
//   then  a second note half a step later (thirty-second notes): { v, deg? }
//   semi  a shift in semitones on top of the scale degree, for playing outside the key

// A strong fill for one or two parts, `len` steps long, ending the loop. The
// parts interlock, trade or hit together, get louder, and double up into
// thirty-second notes. Returns { id: [[offset, cell], ...] }.
export function genFill(len, ids, h, steps, n) {
  const style = any(['interlock', 'interlock', 'trade', 'together']), home = h.prog[0], dir = any([-1, 1]);
  const out = Object.fromEntries(ids.map((id) => [id, []]));
  for (let i = 0; i < len; i++) {
    const f = (i + 1) / len, last = i === len - 1, togo = len - 1 - i;
    let who = ids;
    if (last || ids.length < 2) who = ids;
    else if (style === 'together') who = i % 3 === 0 || togo < 3 ? ids : [];
    else if (style === 'trade') who = [ids[Math.floor(i / 2) % 2]];
    else who = chance(0.2) ? ids : [ids[i % 2]];
    for (const id of who) {
      const cell = { v: Math.min(1, 0.5 + 0.5 * f + (last ? 0.1 : 0)), len: 1 };
      if (id === 'lead') cell.deg = home + n - dir * togo; // a run that arrives on the first chord
      else if (id === 'bass') cell.deg = togo <= 2 ? home - togo : i % 2 ? home + n : home;
      else if (id === 'chord') cell.degs = triad(rootAt(h, steps - len + i));
      if (!last && chance(0.15 + 0.35 * f)) cell.then = id === 'lead' ? { v: cell.v * 0.8, deg: cell.deg + 2 } : { v: cell.v * 0.75 };
      out[id].push([i, cell]);
    }
  }
  return out;
}

// An improvised solo, `total` steps long: runs, arpeggios, a shape repeated
// on other notes, stabs, held notes and silences. Some stretches are played
// a semitone (or a tritone) outside the key and then land back inside. It
// ends with a run that arrives on the key note at step `total`, which is the
// first step after the solo. Returns a Map of step -> cell. `wild` is the
// crazy one: nearly all fast runs, most of them at double speed, more of it
// outside the key and hardly a breath. `start` is the step of the loop it
// starts on.
export function genSolo(total, h, steps, n, bends, wild = false, start = 0) {
  const out = new Map(), lo = -3, hi = n + 4, home = total - 8;
  const root = (s) => rootAt(h, (start + s) % steps);
  const put = (s, cell) => { if (s >= 0 && s < total) out.set(s, cell); };
  const walk = (d, by) => (d + by > hi || d + by < lo ? d - by : d + by);
  const isTone = (d, r) => [0, 2, 4].includes((((d - r) % n) + n) % n);
  let s = 0, deg = toChord(any([2, 4, n]), root(0), n), last = '';
  while (s < home) {
    const left = home - s;
    const semi = s >= 8 && left > 8 && chance(wild ? 0.5 : 0.3) ? any([1, 1, -1, 6]) : 0; // this stretch is outside the key
    let kind = wild
      ? (s === 0 ? any(['run', 'sequence']) : any(['run', 'run', 'run', 'run', 'arp', 'arp', 'sequence', 'sequence', 'stabs', 'space']))
      : (s === 0 ? any(['stabs', 'long', 'sequence']) : any(['run', 'arp', 'arp', 'sequence', 'sequence', 'stabs', 'stabs', 'long', 'long', 'space', 'space', 'space']));
    if (kind === last) kind = wild ? 'run' : last === 'space' ? 'long' : 'space';
    last = kind;
    if (kind === 'space') { s += any([3, 4, 6]); continue; }
    if (kind === 'long') {
      deg = toChord(walk(deg, any([-3, -2, 2, 3])), root(s), n);
      const cell = { v: 0.9, len: any([4, 5, 6]), deg, semi };
      if (bends) { if (chance(0.6)) cell.scoop = any([-2, -1, 2]); else cell.fall = any([-3, -5]); }
      put(s, cell);
      s += cell.len + any([0, 1, 2]);
      continue;
    }
    if (kind === 'stabs') {
      const r = any([[0, 3, 6], [0, 3, 6, 9], [0, 2, 3, 6], [1, 4, 7, 10]]), alt = chance(0.5) ? n : 0;
      r.forEach((x, i) => put(s + x, { v: i % 2 ? 0.7 : 0.95, len: 1, deg: deg + (i % 2 ? alt : 0), semi }));
      s += r[r.length - 1] + any([2, 3, 5]);
      continue;
    }
    if (kind === 'sequence') {
      const shape = any([[0, 1, 2, 0], [0, 2, 1, 3], [0, -1, 1, 0], [0, 2, 4, 2], [0, 1, 2]]), by = any([-1, -1, -2, 1]);
      for (let r = any([2, 3, 3]); r > 0; r--) {
        const twice = wild && chance(0.5);
        shape.forEach((x, i) => put(s + i, { v: i === 0 ? 0.95 : 0.68, len: 1, deg: deg + x, semi, ...(twice ? { then: { deg: deg + x + (by < 0 ? -1 : 1), v: 0.6 } } : {}) }));
        s += shape.length;
        deg = walk(deg, by);
      }
      s += any([0, 1, 2]);
      continue;
    }
    // a run up or down the scale, or an arpeggio through the chord notes; sometimes at double speed
    const len = Math.min(left, any(wild ? [6, 8, 10, 12] : [4, 5, 6, 8])), fast = chance(wild ? 0.8 : 0.1), at = s;
    let dir = deg > n ? -1 : deg < 2 ? 1 : any([-1, 1]);
    const step = (d) => {
      if (d + dir > hi || d + dir < lo) dir = -dir;
      let x = d + dir;
      if (kind === 'arp') while (!isTone(x, root(at)) && x < hi && x > lo) x += dir;
      else if (chance(0.12)) x += dir; // a skip
      return x;
    };
    for (let i = 0; i < len; i++) {
      deg = step(deg);
      const cell = { v: Math.min(1, 0.55 + (0.4 * i) / len + ((s + i) % 4 === 0 ? 0.1 : 0)), len: 1, deg, semi };
      if (fast) { deg = step(deg); cell.then = { deg, v: cell.v * 0.85 }; }
      put(s + i, cell);
    }
    s += len;
    if (s < home && chance(0.7)) { // land on a chord note, back inside the key
      deg = toChord(deg + dir, root(s), n);
      const cell = { v: 0.95, len: any([2, 3, 4]), deg };
      if (bends && chance(0.3)) cell.fall = any([-3, -5, -12]);
      put(s, cell);
      s += cell.len + any([0, 1, 2]);
    }
  }
  // the way home
  const target = Math.abs(deg - n) < Math.abs(deg) ? n : 0, dir = target === 0 || deg >= target ? -1 : 1;
  const from = Math.max(s, total - any([4, 6, 8]));
  for (let i = from; i < total; i++) put(i, { v: 0.6 + (0.4 * (i - from)) / (total - from), len: 1, deg: target - dir * (total - i) });
  out.set(total, { v: 1, len: 4, deg: target });
  return out;
}

// A recording cut up and scratched for `total` steps. `marks` are the times
// (in seconds) of its attacks and D its length; sd is the length of a step.
// It works its way through the recording: stutters on one attack, plays
// stretches straight, rocks a piece forwards and backwards, rolls in
// thirty-second notes, slows down or speeds up. Returns a list of
//   { s, at, len, rate?, rev?, scoop?, fall?, v }
// s is the step (it can be a half), at the place in the recording, len in steps.
export function genScratch(total, sd, marks, D) {
  const out = [];
  if (marks.length < 2) marks = [0, D * 0.25, D * 0.5, D * 0.75];
  let s = 0, k = 0, last = '';
  while (s < total) {
    const m = marks[k % marks.length], left = total - s;
    let kind = left <= 2 ? 'chunk' : any(['stutter', 'stutter', 'chunk', 'chunk', 'chunk', 'rock', 'rock', 'roll', 'bend', 'rest']);
    if (kind === 'rest' && (last === 'rest' || s === 0)) kind = 'chunk';
    last = kind;
    if (kind === 'rest') s += any([1, 2]);
    else if (kind === 'stutter') { // the same attack again and again, then on
      const n = Math.min(left, any([2, 3, 3, 4]));
      for (let i = 0; i < n; i++) out.push({ s: s + i, at: m, len: i === n - 1 ? 1.5 : 0.8, v: 0.7 + (0.3 * i) / n });
      s += n; k++;
    } else if (kind === 'rock') { // forwards and back over one piece, like a hand on a record
      const n = Math.min(Math.floor(left / 2), any([1, 2, 2, 3])), bend = any([-7, -5, -12]);
      for (let i = 0; i < n; i++) {
        out.push({ s: s + 2 * i, at: m, len: 1, fall: bend, v: 0.95 });
        out.push({ s: s + 2 * i + 1, at: m, len: 1, rev: true, fall: bend, v: 0.8 });
      }
      s += 2 * n;
    } else if (kind === 'roll') { // thirty-second notes, rising
      const n = Math.min(left, any([1, 2, 2]));
      for (let i = 0; i < 2 * n; i++) out.push({ s: s + i / 2, at: m, len: 0.5, rate: 1 + 0.12 * i, v: 0.6 + (0.4 * i) / (2 * n) });
      s += n; k++;
    } else if (kind === 'bend') { // a stretch at the wrong speed
      const len = Math.min(left, any([2, 3, 4])), rate = any([0.5, 0.67, 1.5, 2]);
      out.push({ s, at: m, len, rate, fall: chance(0.5) ? any([-12, -7, 5]) : 0, v: 0.9 });
      s += len; k++;
    } else { // a stretch played straight
      const len = Math.min(left, any([2, 2, 3, 4, 6]));
      out.push({ s, at: m, len, v: 1 });
      s += len; k += any([1, 1, 2]);
    }
  }
  return out;
}
