// Finding a shared beat. Pure functions of onset times, so they run in Node.
//
// All times here are on the "scheduling clock": the time at which the page
// would have to schedule a sound for it to coincide with yours.

// How well do the onsets sit on an evenly spaced grid of period p?
// R = |mean of exp(2*pi*i*t/p)|, 1 when every onset is on the grid.
function gridFit(onsets, p) {
  let re = 0, im = 0;
  for (const t of onsets) {
    const ph = (2 * Math.PI * (t - onsets[0])) / p;
    re += Math.cos(ph); im += Math.sin(ph);
  }
  return { r: Math.hypot(re, im) / onsets.length, ang: Math.atan2(im, re) };
}

// The coarsest grid (in the range) that the onsets all sit on, as
// { unit, beat, phase, r }: `unit` is the grid spacing, `beat` is the unit
// doubled or halved into a comfortable tempo, and `phase` is the time of one beat.
export function fitGrid(onsets, { pMin = 0.2, pMax = 1.0, need = 0.8 } = {}) {
  if (onsets.length < 4) return null;
  const step = pMin * 0.004, pts = [];
  for (let p = pMin; p <= pMax; p += step) pts.push({ p, ...gridFit(onsets, p) });
  const top = Math.max(...pts.map((x) => x.r));
  if (top < need) return null;
  let pick = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], peak = (i === 0 || a.r >= pts[i - 1].r) && (i === pts.length - 1 || a.r >= pts[i + 1].r);
    if (peak && a.r >= top - 0.08) pick = a; // keeps the last, i.e. the longest period
  }
  // refine the period
  for (let p = pick.p - step; p <= pick.p + step; p += step / 10) {
    const f = gridFit(onsets, p);
    if (f.r > pick.r) pick = { p, ...f };
  }
  const unit = pick.p, origin = onsets[0] + (pick.ang / (2 * Math.PI)) * unit;
  let beat = unit, per = 1;
  while (beat < 0.4) { beat *= 2; per *= 2; }
  while (beat > 0.85) beat /= 2;
  // which of the units in a beat is "the" beat: the one most onsets land on
  let phase = origin;
  if (per > 1) {
    const votes = new Array(per).fill(0);
    for (const t of onsets) votes[((Math.round((t - origin) / unit) % per) + per) % per]++;
    phase = origin + votes.indexOf(Math.max(...votes)) * unit;
  }
  return { unit: Math.min(unit, beat), beat, phase, r: pick.r };
}

export class Pulse {
  constructor() { this.onsets = []; this.grid = null; this.misses = 0; this.lastFit = 0; }
  reset() { this.onsets = []; this.grid = null; this.misses = 0; }
  // Returns 'locked', 'lost' or null.
  add(times, now) {
    this.onsets.push(...times);
    this.onsets = this.onsets.filter((t) => t > now - 10).sort((a, b) => a - b);
    const was = this.grid;
    if (this.grid && times.length) {
      const g = this.grid;
      const err = times.map((t) => Math.abs((t - g.phase) / g.unit - Math.round((t - g.phase) / g.unit)));
      if (err.reduce((a, b) => a + b, 0) / err.length < 0.19) {
        this.misses = 0; this.lastFit = now;
        // follow small drifts in tempo and timing
        const near = fitGrid(this.onsets, { pMin: g.unit * 0.97, pMax: g.unit * 1.03, need: 0.5 });
        if (near) {
          const k = Math.round((g.phase - near.phase) / near.unit);
          this.grid = { ...g, unit: near.unit, beat: near.unit * Math.round(g.beat / g.unit), phase: near.phase + k * near.unit, r: near.r };
        }
        return null;
      }
      if (++this.misses < 2) return null;
      this.grid = null;
      this.onsets = [...times]; // start again from what was just played
    }
    if (!this.grid && this.onsets.length >= 5) {
      const g = fitGrid(this.onsets, { need: this.onsets.length >= 8 ? 0.8 : 0.88 }); // a handful of onsets must fit very well
      if (g) { this.grid = g; this.misses = 0; this.lastFit = now; return 'locked'; }
    }
    return was && !this.grid ? 'lost' : null;
  }
  // A grid nobody has played on for a while is forgotten.
  expire(now) {
    if (this.grid && now - this.lastFit > 16) { this.grid = null; return true; }
    return false;
  }
  nextBeat(after) {
    const g = this.grid;
    return g.phase + Math.ceil((after - g.phase) / g.beat - 1e-6) * g.beat;
  }
  snap(dt) { return Math.round(dt / this.grid.unit) * this.grid.unit; } // a time difference, onto the grid
}

// ---------- measuring the round trip ----------
// Loudness in short hops, then only the rises: attacks line up more sharply
// than whole envelopes.
export function rises(x, hop) {
  const n = Math.floor(x.length / hop), out = new Float32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) s += Math.abs(x[j]);
    s /= hop;
    out[i] = Math.max(0, s - prev);
    prev = s;
  }
  return out;
}
// Where does `ref` (what was played) appear in `mic` (what came back)?
// `at` is where ref would start in mic if there were no delay. Returns the
// delay in hops and a 0..1 score.
export function findLag(ref, mic, at, maxLag) {
  let er = 0;
  for (const v of ref) er += v * v;
  let best = { lag: 0, score: 0 };
  for (let lag = 0; lag <= maxLag; lag++) {
    let s = 0, em = 0;
    for (let k = 0; k < ref.length; k++) {
      const m = mic[at + lag + k];
      if (m === undefined) continue;
      s += ref[k] * m; em += m * m;
    }
    const score = er && em ? s / Math.sqrt(er * em) : 0;
    if (score > best.score) best = { lag, score };
  }
  return best;
}
