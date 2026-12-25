// What the chat goes by: a recording described as an envelope shape plus a
// sequence of syllables. A syllable is a tone (with a pitch and a contour),
// one of four kinds of noise, or one of two kinds of silence.
// Pure functions of the samples and the measurements from analysis.js.

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

export const NOISES = ['tick', 'thud', 'hiss', 'rumble']; // short bright, short dark, long bright, long dark
export const SILENCES = ['gap', 'pause']; // under a quarter of a second, and longer
export const isSound = (s) => s.cls !== 'gap' && s.cls !== 'pause';

const HOP = 0.005; // the level is followed in 5 ms steps
const SHORT = 0.18, BRIGHT = 2200, PAUSE = 0.25;

// Level in 5 ms steps (rms), lightly smoothed.
export function levelCurve(x, sr) {
  const win = Math.max(1, Math.round(sr * HOP)), n = Math.floor(x.length / win), raw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * win; j < (i + 1) * win; j++) s += x[j] * x[j];
    raw[i] = Math.sqrt(s / win);
  }
  return raw;
}
function smooth(v, r) {
  const out = new Float32Array(v.length);
  let sum = 0;
  for (let i = 0; i < v.length + r; i++) {
    if (i < v.length) sum += v[i];
    if (i - 2 * r - 1 >= 0) sum -= v[i - 2 * r - 1];
    const c = i - r;
    if (c >= 0) out[c] = sum / (Math.min(v.length - 1, c + r) - Math.max(0, c - r) + 1);
  }
  return out;
}

// The stretches where something is sounding, as [from, to) in 5 ms steps.
function soundingRuns(env, thr) {
  const on = Array.from(env, (v) => v > thr);
  const fill = (val, maxLen) => { // flip runs of `!val` shorter than maxLen that sit between runs of `val`
    for (let i = 0; i < on.length;) {
      if (on[i] === val) { i++; continue; }
      let j = i;
      while (j < on.length && on[j] !== val) j++;
      if (i > 0 && j < on.length && j - i < maxLen) for (let k = i; k < j; k++) on[k] = val;
      i = j;
    }
  };
  fill(true, 8); // a dip of under 40 ms is not a silence
  const runs = [];
  for (let i = 0; i < on.length;) {
    if (!on[i]) { i++; continue; }
    let j = i;
    while (j < on.length && on[j]) j++;
    if (j - i >= 3) runs.push([i, j]); // 15 ms at least
    i = j;
  }
  return runs;
}

// The whole recording's envelope in a word.
//   blip      over almost before it began
//   struck    loudest at the start, then dies away
//   swelling  loudest near the end
//   steady    held at about one level
//   arched    rises and falls
//   rippling  one stretch of sound with several bumps in it
//   bursts    several separate sounds with silence between
export function envelopeShape(env, runs, bumps) {
  const dur = env.length * HOP;
  let peak = 1e-9, at = 0, sum = 0, n = 0;
  const a = runs.length ? runs[0][0] : 0, b = runs.length ? runs[runs.length - 1][1] : env.length;
  for (let i = a; i < b; i++) { if (env[i] > peak) { peak = env[i]; at = i; } sum += env[i]; n++; }
  const pos = n > 1 ? (at - a) / (n - 1) : 0, sustain = n ? sum / n / peak : 0;
  // separate sounds: stretches with at least a tenth of a second of silence between them
  let separate = runs.length ? 1 : 0;
  for (let i = 1; i < runs.length; i++) if (runs[i][0] - runs[i - 1][1] >= 20) separate++;
  if (dur < 0.25 && separate <= 1) return 'blip';
  if (separate >= 3) return 'bursts';
  if (bumps >= 3 || runs.length >= 3) return 'rippling';
  if (sustain > 0.6) return 'steady';
  if (pos < 0.25 && sustain < 0.4) return 'struck';
  if (pos > 0.65) return 'swelling';
  return 'arched';
}

// Cuts a recording into syllables. `a` is what analyze() returned for it and
// `notes` what notesFromTrack() made of its pitch track.
// Returns { syllables, shape, env } where env is the smoothed level in 5 ms
// steps, scaled so its peak is 1.
export function syllabify(x, sr, a, notes = []) {
  const raw = levelCurve(x, sr), env = smooth(raw, 2), slow = smooth(raw, 5);
  let peak = 1e-6;
  for (const v of env) peak = Math.max(peak, v);
  const runs = soundingRuns(env, peak * 0.07);
  if (!runs.length) runs.push([0, env.length]);
  const track = a.track, F = a.frames;
  const voicedAt = (t) => track[Math.min(track.length - 1, Math.max(0, Math.round(t * 100)))] != null;

  const syl = [];
  let bumps = 0, prevEnd = 0;
  for (const [r0, r1] of runs) {
    const t0 = r0 * HOP, t1 = r1 * HOP;
    if (t0 - prevEnd >= 0.05 && syl.length) syl.push({ t: prevEnd, dur: t0 - prevEnd, cls: t0 - prevEnd >= PAUSE ? 'pause' : 'gap' });
    // places to cut inside this stretch, strongest reasons first
    const cuts = [];
    const add = (t, why) => { if (t > t0 + 0.06 && t < t1 - 0.05 && cuts.every((c) => Math.abs(c.t - t) >= 0.07)) cuts.push({ t, why }); };
    for (const o of a.onsets) add(o, 'attack');
    // a dip in level to under half of the peaks on either side
    for (let i = r0 + 2; i < r1 - 2; i++) {
      if (!(slow[i] <= slow[i - 1] && slow[i] < slow[i + 1])) continue;
      // the bumps next to it on either side (ripples do not count as bumps)
      let left = 0, right = 0;
      for (let k = i - 1; k > Math.max(r0, i - 60); k--) if (slow[k] >= slow[k - 1] && slow[k] > slow[k + 1] && slow[k] > 1.15 * slow[i]) { left = slow[k]; break; }
      for (let k = i + 1; k < Math.min(r1 - 1, i + 60); k++) if (slow[k] > slow[k - 1] && slow[k] >= slow[k + 1] && slow[k] > 1.15 * slow[i]) { right = slow[k]; break; }
      const wall = 0.7 * Math.min(left, right);
      if (!(slow[i] < 0.5 * Math.min(left, right))) continue;
      // a dip is brief; a longer quiet stretch is a sound of its own, whose ends are found in other ways
      let lo = i, hi = i;
      while (lo > r0 && slow[lo - 1] < wall) lo--;
      while (hi < r1 - 1 && slow[hi + 1] < wall) hi++;
      let lowest = i;
      for (let k = lo; k <= hi; k++) if (slow[k] < slow[lowest]) lowest = k;
      if (hi - lo < 30 && lowest === i) add(i * HOP, 'dip');
    }
    // where a pitch starts or stops, if it then stays that way for 40 ms
    for (let i = Math.round(t0 * 100) + 4; i < Math.round(t1 * 100) - 4 && i + 4 < track.length; i++) {
      const was = track[i - 1] != null, is = track[i] != null;
      if (was === is) continue;
      let ok = true;
      for (let k = 1; k <= 4; k++) if ((track[i - k] != null) !== was || (track[i + k - 1] != null) !== is) ok = false;
      if (ok) add(i / 100, 'voice');
    }
    for (const n of notes) add(n.t, 'note');
    cuts.sort((p, q) => p.t - q.t);
    const edges = [t0, ...cuts.map((c) => c.t), t1], whys = ['start', ...cuts.map((c) => c.why)];
    bumps = Math.max(bumps, edges.length - 1);
    for (let i = 0; i + 1 < edges.length; i++) {
      // a long stretch is taken in pieces of a third of a second or so
      const len = edges[i + 1] - edges[i], k = len > 0.55 ? Math.round(len / 0.32) : 1;
      for (let j = 0; j < k; j++) syl.push({ t: edges[i] + (j * len) / k, dur: len / k, why: j ? 'long' : whys[i], cont: j > 0 || whys[i] === 'note' || whys[i] === 'voice' });
    }
    prevEnd = t1;
  }

  syl.forEach((s, index) => {
    s.index = index;
    if (s.cls) return; // a silence
    const i0 = Math.floor(s.t / HOP), i1 = Math.max(i0 + 1, Math.ceil((s.t + s.dur) / HOP));
    let pk = 0, sq = 0;
    for (let i = i0; i < i1 && i < raw.length; i++) { pk = Math.max(pk, raw[i]); sq += raw[i] * raw[i]; }
    s.peak = pk; s.rms = Math.sqrt(sq / (i1 - i0));
    const f0 = Math.min(Math.max(0, F.energy.length - 1), Math.floor(s.t / F.hop)), f1 = Math.min(F.energy.length, Math.max(f0 + 1, Math.ceil((s.t + s.dur) / F.hop)));
    let e = 0, c = 0, fl = 0;
    for (let f = f0; f < f1; f++) { e += F.energy[f]; c += F.cents[f] * F.energy[f]; fl += F.flats[f] * F.energy[f]; }
    s.centroid = e ? c / e : a.centroid; s.flat = e ? fl / e : a.flatness;
    const ms = track.slice(Math.floor(s.t * 100), Math.ceil((s.t + s.dur) * 100)), v = ms.filter((m) => m != null);
    if (v.length >= 3 && v.length >= 0.5 * ms.length) {
      s.cls = 'tone';
      s.pitch = median(v);
      const third = Math.max(1, Math.floor(v.length / 3));
      s.p0 = median(v.slice(0, third)); s.p1 = median(v.slice(-third));
      s.contour = s.p1 - s.p0 > 0.8 ? 'rise' : s.p1 - s.p0 < -0.8 ? 'fall' : 'level';
    } else {
      const bright = s.centroid >= BRIGHT;
      s.cls = s.dur < SHORT ? (bright ? 'tick' : 'thud') : (bright ? 'hiss' : 'rumble');
      s.pitch = null;
    }
  });
  // scale the drawn envelope to 1
  const shapeEnv = Float32Array.from(slow, (v) => Math.min(1, v / peak));
  return { syllables: syl, shape: envelopeShape(slow, runs, bumps), env: shapeEnv, peak };
}

// The level (0..1) of a recording's envelope at time t.
export const envAt = (env, t) => env[Math.max(0, Math.min(env.length - 1, Math.round(t / HOP)))] || 0;

// ---------- comparing syllables ----------
// How unlike two sounding syllables are: kind first, then pitch, length,
// brightness. 0 is the same.
export function unlike(a, b) {
  let d = 0;
  if (a.cls !== b.cls) d += (a.cls === 'tone') !== (b.cls === 'tone') ? 3 : 1.2;
  if (a.cls === 'tone' && b.cls === 'tone') {
    d += Math.min(3, Math.abs(a.pitch - b.pitch) / 4);
    if (a.contour !== b.contour) d += 0.4;
  }
  d += Math.min(2, Math.abs(Math.log2(a.dur / b.dur)));
  d += Math.min(1.5, 0.6 * Math.abs(Math.log2(Math.max(100, a.centroid) / Math.max(100, b.centroid))));
  return d;
}

// ---------- saying what was heard ----------
const NOTE = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
export const noteName = (m) => NOTE[((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);
const ARROW = { rise: '↗', fall: '↘', level: '' };
export const sylName = (s) => (s.cls === 'tone' ? noteName(s.pitch) + ARROW[s.contour] : s.cls === 'gap' ? '·' : s.cls === 'pause' ? '—' : s.cls);
export function sequenceText(syl, max = 14) {
  // a long sound was taken in pieces: name it once
  const names = syl.filter((s, i) => !(s.why === 'long' && i && sylName(syl[i - 1]) === sylName(s))).map(sylName);
  return names.slice(0, max).join(' ') + (names.length > max ? ' …' : '');
}
