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

let nextId = 1;
export function makePhrase(samples, sr, ctx) {
  const a = analyze(samples, sr);
  const buffer = ctx.createBuffer(1, samples.length, sr);
  buffer.copyToChannel(samples, 0);
  const notes = notesFromTrack(a.track);
  const p = { id: nextId++, at: Date.now(), buffer, ...a, notes };

  const starts = a.slices.map((s) => refineOnset(samples, sr, s.t));
  p.cuts = a.slices.map((s, i) => {
    const attack = starts[i], t = Math.max(0, attack - 0.004);
    const end = i + 1 < starts.length ? Math.max(t + 0.02, starts[i + 1] - 0.004) : a.duration;
    let peak = 1e-4;
    for (let j = Math.floor(t * sr), e = Math.min(samples.length, Math.floor(Math.min(end, t + 0.25) * sr)); j < e; j++) peak = Math.max(peak, Math.abs(samples[j]));
    // the longest held note inside this cut, if any: what chords are built from
    // (the part of a note that falls inside the cut; a note is often detected a little before its attack)
    const held = notes.map((n) => ({ ...n, t: Math.max(n.t, t), dur: Math.min(n.t + n.dur, end) - Math.max(n.t, t) }))
      .filter((n) => n.dur >= 0.14).sort((x, y) => y.dur - x.dur)[0] || null;
    return {
      phrase: p, index: i, t, dur: end - t, attack: attack - t, peak,
      gain: Math.max(0.3, Math.min(5, 0.45 / peak)), // evens out quiet and loud sounds
      pitch: held ? held.midi : s.pitch, centroid: s.centroid, flat: s.flat, held,
    };
  }).filter((c) => c.dur >= 0.04);
  if (!p.cuts.length) p.cuts = [{ phrase: p, index: 0, t: 0, dur: a.duration, attack: 0, peak: 0.3, gain: 1, pitch: a.medPitch, centroid: a.centroid, flat: a.flatness, held: null }];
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
