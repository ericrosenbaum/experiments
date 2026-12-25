// Turns a recording into a phrase: the measurements from analysis.js, plus
// the things both new apps need for cutting sounds up and re-pitching them:
//   cuts   one per note, with a tightened start time and a loudness
//   notes  the tune, if there is one: [{ t, dur, midi }]
import { analyze } from '../analysis.js';

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

// analysis.js finds onsets to the nearest ~10 ms. Find the attack itself: the
// point where the level first reaches a fifth of the local peak.
export function refineOnset(x, sr, t) {
  const a = Math.max(0, Math.floor((t - 0.03) * sr)), b = Math.min(x.length, Math.floor((t + 0.05) * sr));
  const win = Math.max(1, Math.round(sr * 0.001));
  let peak = 0;
  const env = [];
  for (let i = a; i + win <= b; i += win) {
    let m = 0;
    for (let j = i; j < i + win; j++) m = Math.max(m, Math.abs(x[j]));
    env.push(m);
    peak = Math.max(peak, m);
  }
  if (peak < 1e-4) return t;
  const k = env.findIndex((m) => m >= 0.2 * peak);
  return (a + k * win) / sr;
}

// Notes from the pitch track (one value per 10 ms): a note is a stretch where
// the pitch stays within most of a semitone.
export function notesFromTrack(track, hop = 0.01) {
  const notes = [];
  let cur = null, gap = 0;
  const close = () => {
    if (cur && cur.vals.length >= 8) {
      const midi = median(cur.vals);
      notes.push({
        t: cur.i0 * hop, dur: (cur.i1 - cur.i0 + 1) * hop, midi,
        wobble: cur.vals.reduce((sum, v) => sum + Math.abs(v - midi), 0) / cur.vals.length, // how far it strays from its pitch, in semitones
        solid: cur.vals.length / (cur.i1 - cur.i0 + 1), // how much of it had a clear pitch
      });
    }
    cur = null;
  };
  track.forEach((m, i) => {
    if (m == null) { if (cur && ++gap > 5) close(); return; }
    if (cur && Math.abs(m - median(cur.vals.slice(-12))) > 0.8) {
      const ahead = track.slice(i, i + 4).filter((v) => v != null);
      if (ahead.length >= 3 && ahead.every((v) => Math.abs(v - m) < 0.8)) close(); // a new note, not a glitch
      else return;
    }
    if (!cur) cur = { i0: i, i1: i, vals: [] };
    cur.vals.push(m); cur.i1 = i; gap = 0;
  });
  close();
  return notes;
}

// More places to cut than the clear attacks analysis.js finds: every rise in
// level, every change of note, and long stretches broken into pieces.
// Returns [{ t, attack }] in order; `attack` is false where the sound is
// already going.
function finePoints(samples, sr, a, notes) {
  const pts = a.slices.map((s) => ({ t: s.t, attack: true }));
  const far = (t, gap = 0.07) => t < a.duration - 0.06 && pts.every((p) => Math.abs(p.t - t) >= gap);
  // the level in 5 ms steps: a rise to double within 20 ms, from something quiet, is an attack
  const win = Math.round(sr * 0.005), env = [];
  let peak = 1e-4;
  for (let i = 0; i + win <= samples.length; i += win) {
    let m = 0;
    for (let j = i; j < i + win; j++) m = Math.max(m, Math.abs(samples[j]));
    env.push(m);
    peak = Math.max(peak, m);
  }
  for (let i = 4; i < env.length; i++) {
    const t = (i - 2) * 0.005;
    if (env[i] > 0.15 * peak && env[i] > 2 * env[i - 4] + 0.02 * peak && far(t)) pts.push({ t, attack: true });
  }
  for (const n of notes) if (far(n.t, 0.09)) pts.push({ t: n.t, attack: false });
  pts.sort((x, y) => x.t - y.t);
  // anything still longer than 0.7 s is cut into equal pieces of 0.35 s or so
  for (let i = pts.length - 1; i >= 0; i--) {
    const end = i + 1 < pts.length ? pts[i + 1].t : a.duration, k = Math.floor((end - pts[i].t) / 0.35);
    for (let j = k - 1; j >= 1; j--) pts.splice(i + 1, 0, { t: pts[i].t + (j * (end - pts[i].t)) / k, attack: false });
  }
  return pts;
}

let nextId = 1;
export const resetIds = () => { nextId = 1; };
// Give a phrase made with `dry` its number after all.
export const claim = (p) => { if (!p.id) { p.id = nextId++; p.hue = Math.round((p.id * 137.508) % 360); } return p; };
// fine: cut the recording into as many usable pieces as possible (the looper)
// dry: only to look at; it is given no number
export function makePhrase(samples, sr, ctx, { fine = false, dry = false } = {}) {
  const a = analyze(samples, sr);
  const buffer = ctx.createBuffer(1, samples.length, sr);
  buffer.copyToChannel(samples, 0);
  const notes = notesFromTrack(a.track);
  const p = { id: dry ? 0 : nextId++, at: Date.now(), buffer, ...a, notes };

  let slices = a.slices, starts;
  if (fine) {
    const pts = finePoints(samples, sr, a, notes), F = a.frames, median = (v) => [...v].sort((x, y) => x - y)[v.length >> 1];
    starts = pts.map((q) => (q.attack ? refineOnset(samples, sr, q.t) : q.t));
    slices = pts.map((q, i) => { // what each piece sounds like at its start, measured as analysis.js does
      const end = i + 1 < pts.length ? pts[i + 1].t : a.duration;
      const f0 = Math.min(Math.max(0, F.energy.length - 1), Math.floor(q.t / F.hop)), f1 = Math.min(F.energy.length, Math.max(f0 + 1, Math.ceil(Math.min(end, q.t + 0.15) / F.hop)));
      let e = 0, c = 0, fl = 0;
      for (let f = f0; f < f1; f++) { e += F.energy[f]; c += F.cents[f] * F.energy[f]; fl += F.flats[f] * F.energy[f]; }
      const ms = a.track.slice(Math.floor(q.t * 100), Math.ceil(end * 100)).filter((v) => v != null);
      return { t: q.t, dur: end - q.t, centroid: e ? c / e : 0, flat: e ? fl / e : 0, pitch: ms.length >= 3 ? median(ms) : null, hit: q.attack };
    });
  } else starts = a.slices.map((s) => refineOnset(samples, sr, s.t));
  p.cuts = slices.map((s, i) => {
    const attack = starts[i], t = Math.max(0, attack - 0.004);
    const end = i + 1 < starts.length ? Math.max(t + 0.02, starts[i + 1] - 0.004) : a.duration;
    let peak = 1e-4;
    for (let j = Math.floor(t * sr), e = Math.min(samples.length, Math.floor(Math.min(end, t + 0.25) * sr)); j < e; j++) peak = Math.max(peak, Math.abs(samples[j]));
    // the longest held note inside this cut, if any: what chords are built from
    // (the part of a note that falls inside the cut; a note is often detected a little before its attack)
    // (with fine cuts a held note may run on past the end of its cut: the whole of it is kept)
    const held = notes.map((n) => ({ ...n, t: Math.max(n.t, t), dur: Math.min(n.t + n.dur, end) - Math.max(n.t, t), all: n.t + n.dur - Math.max(n.t, t) }))
      .filter((n) => n.dur >= 0.14).sort((x, y) => y.dur - x.dur).map((n) => (fine ? { ...n, dur: n.all } : n))[0] || null;
    // how strong its first 60 ms are: what matters when it is used as a drum
    let sq = 0, cnt = 0;
    for (let j = Math.floor(attack * sr), e = Math.min(samples.length, j + Math.floor(0.06 * sr)); j < e; j++) { sq += samples[j] * samples[j]; cnt++; }
    const rms = Math.sqrt(sq / Math.max(1, cnt)) + 1e-5;
    return {
      phrase: p, index: i, t, dur: end - t, attack: attack - t, peak,
      hit: s.hit !== false, // does it start with an attack?
      gain: Math.max(0.3, Math.min(5, 0.45 / peak)), // evens out quiet and loud sounds
      punch: Math.max(0.3, Math.min(16, 0.24 / rms, 1.3 / peak)), // the same for drums: by the energy of the attack, short of clipping
      pitch: held ? held.midi : s.pitch, centroid: s.centroid, flat: s.flat, held,
    };
  }).filter((c) => c.dur >= 0.04);
  // A long stretch is taken in pieces whether or not there is anything in it. A piece more than
  // 20 dB quieter than the loudest one is silence, or the room: it is left out.
  if (fine && p.cuts.length > 1) { const top = Math.max(...p.cuts.map((c) => c.peak)); p.cuts = p.cuts.filter((c) => c.peak >= 0.1 * top); }
  if (!p.cuts.length) p.cuts = [{ phrase: p, index: 0, t: 0, dur: a.duration, attack: 0, peak: 0.3, gain: 1, pitch: a.medPitch, centroid: a.centroid, flat: a.flatness, held: null }];
  p.peak = Math.max(...p.cuts.map((c) => c.peak));
  p.first = p.cuts[0].t + p.cuts[0].attack; // when the first sound in the recording starts
  p.hue = Math.round((p.id * 137.508) % 360);
  // a tune: at least three notes, not all the same
  p.tune = notes.length >= 3 && new Set(notes.map((n) => Math.round(n.midi))).size >= 2 ? notes : null;
  return p;
}

// Colour is pitch class (C red, around the wheel), darker for low octaves.
export function pitchColor(midi) {
  const pc = ((midi % 12) + 12) % 12;
  const light = 34 + Math.max(0, Math.min(1, (midi - 36) / 60)) * 24;
  return `hsl(${Math.round(pc * 30)}, 72%, ${Math.round(light)}%)`;
}
