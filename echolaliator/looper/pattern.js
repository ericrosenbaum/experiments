// Pattern generators for the looper. Pure functions, no audio: they return
// arrays of cells (one slot per sixteenth note, null where nothing plays).
//
// A cell is { v, len, deg?, degs?, scoop?, fall? }:
//   v     loudness, 0..1 (this is where accents and ghost notes live)
//   len   length in steps
//   deg   scale degree for bass and melody (0 is the key note, 7-note scales
//         reach the octave at 7, 5-note scales at 5); degs is a chord
//   scoop, fall   pitch bends in semitones
const rnd = Math.random;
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
export function genChords(steps, o, h) {
  const rhythm = any(STABS[o.density]), cells = empty(steps), long = chance(0.4);
  for (let b = 0; b < steps / 16; b++) rhythm.forEach((s, i) => {
    const at = b * 16 + s, next = i + 1 < rhythm.length ? rhythm[i + 1] : 16;
    cells[at] = { v: o.dynamics ? (i === 0 ? 0.8 : 0.55) : 0.7, len: Math.min(long ? 6 : 2, next - s), degs: triad(rootAt(h, at)) };
  });
  return cells;
}

// A melody: a one-bar rhythm, a wandering line that lands on chord notes on
// the strong beats, and (over two bars) the same rhythm answered differently.
export function genLead(steps, o, h, n, bends) {
  const want = [3, 5, 8][o.density] + Math.floor(rnd() * 2);
  const weight = (s) => (s % 4 === 0 ? 3 : s % 2 === 0 ? 2 : 1);
  const rhythm = new Set([any([0, 0, 2])]);
  for (let guard = 0; rhythm.size < want && guard < 200; guard++) { const s = Math.floor(rnd() * 16); if (rnd() * 3 < weight(s)) rhythm.add(s); }
  const order = [...rhythm].sort((a, b) => a - b), cells = empty(steps);
  let deg = toChord(any([0, 2, 4]), h.prog[0], n), firstBar = [];
  for (let b = 0; b < steps / 16; b++) order.forEach((s, i) => {
    const at = b * 16 + s, root = rootAt(h, at), next = i + 1 < order.length ? order[i + 1] : 16;
    const lastNote = b === steps / 16 - 1 && i === order.length - 1;
    if (b > 0 && i < order.length / 2) deg = firstBar[i]; // the answer starts the same way
    else {
      let move = any([-2, -1, -1, 1, 1, 2, 0]);
      if (deg + move < -1 || deg + move > n + 3) move = -move; // turn round at the edges of its range
      deg += move;
      if (s % 4 === 0 || lastNote) deg = toChord(deg, lastNote ? 0 : root, n);
    }
    if (b === 0) firstBar.push(deg);
    const cell = { v: o.dynamics ? (s % 4 === 0 ? 0.92 : s % 2 === 0 ? 0.74 : 0.56) : 0.85, len: Math.min(4, next - s), deg };
    if (bends && cell.len >= 2 && chance(0.2)) cell.scoop = any([-1, -2, -2, 2]);
    if (bends && lastNote && chance(0.5)) cell.fall = any([-3, -5, -12]);
    cells[at] = cell;
  });
  return cells;
}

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

// A run of quick hits to end the loop with.
export function genFill(steps) {
  const from = steps - any([3, 4, 4, 6]), out = [];
  for (let s = from; s < steps; s++) if (s === steps - 1 || chance(0.75)) out.push([s, { v: 0.45 + (0.55 * (s - from + 1)) / (steps - from), len: 1 }]);
  return out;
}
