// A "patch" is how it answers: a list of steps, written as JSON, that turns
// the sounds it has kept into one clip. The language model writes patches;
// this file runs them. A step is { "op": name, ...settings }. The steps work
// on a list of clips: `pick` fills the list, most steps change every clip in
// it, some reorder or combine the list, and what is left at the end is joined
// into the answer.
//
// To add a building block: add it to OPS and describe it in DOCS.
import * as D from './dsp.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const any = (a) => a[Math.floor(Math.random() * a.length)];
const shuffled = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

export const MAX_SECONDS = 30, DEFAULT_SECONDS = 8;
const MAX_CLIPS = 256, MAX_WORK = 90; // most clips in the list, and most seconds of sound in it

const NOTE = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
// "C4", "F#3", "Bb2" -> MIDI number; a number is passed through
export function midiOf(v) {
  if (typeof v === 'number') return v;
  const m = /^([a-g])([#b]?)(-?\d)?$/i.exec(String(v).trim());
  if (!m) return null;
  return NOTE[m[1].toLowerCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12 * ((m[3] == null ? 4 : +m[3]) + 1);
}
const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10], lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10], pentatonic: [0, 2, 4, 7, 9], minor_pentatonic: [0, 3, 5, 7, 10], blues: [0, 3, 5, 6, 7, 10], whole_tone: [0, 2, 4, 6, 8, 10],
  harmonic_minor: [0, 2, 3, 5, 7, 8, 11], chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const CHORDS = { major: [0, 4, 7], minor: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], sus2: [0, 2, 7], sus4: [0, 5, 7], power: [0, 7, 12], octaves: [-12, 0, 12],
  major7: [0, 4, 7, 11], minor7: [0, 3, 7, 10], dom7: [0, 4, 7, 10], dim7: [0, 3, 6, 9], minor9: [0, 3, 7, 10, 14], major9: [0, 4, 7, 11, 14], add9: [0, 4, 7, 14], cluster: [0, 1, 2, 3] };

// A setting can be a plain value, or { "rand": [lo, hi] } or { "choose": [..] }
// to get a different value every time it is read.
function val(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if (Array.isArray(v.rand)) return +v.rand[0] + Math.random() * (v.rand[1] - v.rand[0]);
    if (Array.isArray(v.choose) && v.choose.length) return any(v.choose);
  }
  return v;
}
const num = (v, def, lo, hi) => { v = val(v); v = typeof v === 'string' && v.trim() !== '' ? +v : v; return clamp(typeof v === 'number' && Number.isFinite(v) ? v : def, lo, hi); };
const semis = (s, def = 0) => (s.semitones != null ? num(s.semitones, def, -48, 48) : s.rate != null ? 12 * Math.log2(num(s.rate, 1, 0.06, 16)) : def);
// length of one step of a pattern or melody, in seconds
const stepLen = (s, def = 0.15) => (s.bpm != null ? 60 / num(s.bpm, 120, 30, 400) / num(s.division, 4, 1, 16) : num(s.step, def, 0.01, 4));

const clip = (x, pitch = null, extra) => ({ x, pitch, ...extra });
const each = (fn) => (list, s, c) => list.map((k, i) => { const r = fn(k, s, c, i); return r instanceof Float32Array ? clip(r, k.pitch) : r; });
const secs = (k, c) => k.x.length / c.sr;

// ---------- choosing sounds from the bank ----------
// Every kept recording is a "phrase"; the pieces it was cut into are "notes".
function candidates(c, s) {
  const from = val(s.from) === 'notes' ? 'notes' : 'phrases', kind = val(s.kind) || 'any', match = s.match ? String(val(s.match)).toLowerCase() : null;
  const out = [];
  for (const p of c.bank) {
    if (kind === 'sounds' && p.words) continue;
    if (kind === 'speech' && !p.words) continue;
    if (match && !(p.words || '').toLowerCase().includes(match)) continue;
    const all = p.buffer.getChannelData(0);
    if (from === 'phrases') out.push({ x: all, pitch: p.medPitch, age: p.id, loud: p.loudDb, bright: p.centroid, noisy: p.flatness, len: p.duration });
    else for (const n of p.cuts) out.push({ x: all.subarray(Math.floor(n.t * c.sr), Math.floor((n.t + n.dur) * c.sr)), pitch: n.pitch, age: p.id + n.index / 1000, loud: n.peak, bright: n.centroid, noisy: n.flat, len: n.dur });
  }
  return out.filter((k) => k.x.length > 64);
}
function pick(list, s, c) {
  let cands = candidates(c, s);
  if (!cands.length) cands = candidates(c, { from: s.from }); // nothing fits the filter: use anything rather than silence
  const by = val(s.by) || 'recent', low = val(s.order) === 'low';
  const key = { recent: 'age', oldest: 'age', pitch: 'pitch', loudness: 'loud', brightness: 'bright', noisiness: 'noisy', length: 'len' }[by];
  if (by === 'pitch' || val(s.pitched)) { const p = cands.filter((k) => k.pitch != null); if (p.length) cands = p; }
  if (by === 'random' || !key) cands = shuffled(cands);
  else cands.sort((a, b) => (by === 'oldest' || (low && by !== 'recent') ? a[key] - b[key] : b[key] - a[key]));
  const skip = Math.min(Math.max(0, cands.length - 1), Math.round(num(s.skip, 0, 0, 999)));
  const got = cands.slice(skip, skip + Math.round(num(s.n, 1, 1, MAX_CLIPS)));
  const clips = got.map((k) => clip(D.fade(k.x, c.sr, 0.002, 0.006), k.pitch));
  if (by === 'recent' && val(s.in_order) !== false) clips.reverse(); // several recent sounds play oldest first, as they happened
  return val(s.add) ? [...list, ...clips] : clips;
}

// ---------- running sub-patches ----------
const sub = (steps, list, c) => runSteps(Array.isArray(steps) ? steps : [], list.map((k) => ({ ...k })), c);
const joined = (list, c, gap = 0) => (list.length === 1 ? list[0] : clip(D.concat(list.map((k) => k.x), c.sr, gap), list[0] ? list[0].pitch : null));

function chord(k, s, c) {
  const q = val(s.quality), ivs = Array.isArray(s.semitones) ? s.semitones.map((v) => num(v, 0, -36, 36)) : CHORDS[q] || CHORDS.major;
  const strum = num(s.strum, 0, 0, 1), keep = val(s.keep_length) !== false;
  const voices = ivs.slice(0, 8).map((iv) => (keep ? D.pitchShift(k.x, c.sr, iv) : D.resample(k.x, 2 ** (iv / 12))));
  const x = D.mixAt(voices, c.sr, voices.map((_, i) => i * strum));
  return clip(x.map((v) => v / Math.sqrt(voices.length)), k.pitch);
}
// The clip played once per note, re-pitched each time. Notes are semitone
// offsets from the clip's own pitch, or note names ("E4").
function melody(k, s, c) {
  const notes = (Array.isArray(s.notes) && s.notes.length ? s.notes : [0, 2, 4, 7]).slice(0, 64), step = stepLen(s, 0.25), hold = num(s.hold, 1, 0.1, 8);
  const voices = [], offs = [];
  notes.forEach((n, i) => {
    n = val(n);
    if (n == null || n === '-' || n === '.') return; // a rest
    let iv = typeof n === 'number' ? n : (midiOf(n) ?? 60) - (k.pitch ?? 60);
    iv = clamp(iv, -36, 36);
    const v = D.resample(k.x, 2 ** (iv / 12));
    voices.push(D.fade(v.subarray(0, Math.min(v.length, Math.round(step * hold * c.sr))), c.sr, 0.003, 0.02));
    offs.push(i * step);
  });
  return clip(D.mixAt(voices, c.sr, offs), k.pitch);
}
function euclid(hits, steps) {
  let out = '';
  for (let i = 0; i < steps; i++) out += (i * hits) % steps < hits ? 'x' : '.';
  return out;
}
// Clips placed on a step grid. One row uses the clips in turn; several rows
// give each row its own clip (row 1 the first clip, and so on).
function pattern(list, s, c) {
  if (!list.length) return list;
  let rows = Array.isArray(s.steps) ? s.steps.map(String) : [String(val(s.steps) || 'x...x...x...x...')];
  if (Array.isArray(s.euclid)) rows = [euclid(Math.round(num(s.euclid[0], 3, 1, 64)), Math.round(num(s.euclid[1], 8, 1, 64)))];
  rows = rows.slice(0, 8).map((r) => r.replace(/\s/g, '').slice(0, 64));
  const step = stepLen(s), loops = Math.round(num(s.loops, 2, 1, 32)), swing = num(s.swing, 0, 0, 0.7), len = num(s.length, 4 * step, 0.02, 10);
  const width = Math.max(1, ...rows.map((r) => r.length)), voices = [], offs = [];
  let turn = 0;
  for (let l = 0; l < loops; l++) rows.forEach((row, r) => {
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      if (ch === '.' || ch === '-' || ch === '_') continue;
      const k = rows.length > 1 ? list[r % list.length] : list[turn++ % list.length];
      const g = ch === 'X' ? 1 : ch === 'o' ? 0.35 : 0.7; // X accent, x normal, o ghost
      const piece = D.fade(k.x.subarray(0, Math.min(k.x.length, Math.round(len * c.sr))), c.sr, 0.002, 0.012);
      voices.push(piece.map((v) => v * g));
      offs.push((l * width + i + (i % 2 ? swing : 0)) * step);
      if (voices.length >= 600) return;
    }
  });
  const x = D.mixAt(voices, c.sr, offs), full = new Float32Array(Math.max(x.length, Math.round(loops * width * step * c.sr)));
  full.set(x);
  return [clip(full, list[0].pitch)];
}
function chop(list, s, c) {
  const out = [];
  for (const k of list) {
    const parts = s.parts != null ? Math.round(num(s.parts, 8, 1, 128)) : Math.max(1, Math.round(secs(k, c) / num(s.seconds, 0.12, 0.01, 5)));
    const n = Math.max(64, Math.floor(k.x.length / parts)), jitter = num(s.jitter, 0, 0, 1);
    for (let i = 0; i + n <= k.x.length && out.length < MAX_CLIPS; i += n) {
      const a = Math.max(0, Math.min(k.x.length - n, i + Math.round((Math.random() - 0.5) * jitter * n)));
      out.push(clip(D.fade(k.x.slice(a, a + n), c.sr, 0.002, 0.004), k.pitch));
    }
  }
  return out.length ? out : list;
}
const SORT = { pitch: (k) => k.pitch ?? -1, loudness: (k) => D.rmsOf(k.x), length: (k) => k.x.length, brightness: (k, c) => D.crossings(k.x, c.sr) };

// A step that changes one setting from clip to clip: { op: "vary", do: "speed",
// set: "semitones", values: [0, 3, 7] } or from/to, or rand: [lo, hi].
function vary(list, s, c) {
  const name = val(s.do), set = val(s.set);
  if (!OPS[name] || !set) throw new Error('vary needs "do" (an op) and "set" (one of its settings)');
  return list.flatMap((k, i) => {
    const v = Array.isArray(s.values) && s.values.length ? s.values[i % s.values.length]
      : Array.isArray(s.rand) ? { rand: s.rand } : num(s.from, 0, -1e6, 1e6) + (num(s.to, 1, -1e6, 1e6) - num(s.from, 0, -1e6, 1e6)) * (list.length > 1 ? i / (list.length - 1) : 0);
    return OPS[name]([k], { ...(s.with || {}), op: name, [set]: v }, c);
  });
}

export const OPS = {
  pick,
  // --- one clip in, one clip out ---
  reverse: each((k) => D.reverse(k.x)),
  speed: each((k, s) => { const st = semis(s, 0); return clip(D.resample(k.x, 2 ** (st / 12)), k.pitch != null ? k.pitch + st : null); }),
  pitch: each((k, s, c) => { const st = semis(s, 0); return clip(D.pitchShift(k.x, c.sr, st), k.pitch != null ? k.pitch + st : null); }),
  stretch: each((k, s, c) => D.stretch(k.x, c.sr, s.seconds != null ? num(s.seconds, 1, 0.05, MAX_SECONDS) / secs(k, c) : num(s.factor, 2, 0.1, 10))),
  tune: each((k, s, c) => {
    if (k.pitch == null) return k;
    let target = midiOf(val(s.note));
    if (target == null) { // nearest note of a scale
      const sc = SCALES[val(s.scale)] || SCALES.major, root = (midiOf(val(s.root)) ?? 60) % 12;
      let best = Infinity;
      for (let m = Math.floor(k.pitch) - 6; m <= k.pitch + 6; m++) if (sc.includes((((m - root) % 12) + 12) % 12) && Math.abs(m - k.pitch) < Math.abs(best - k.pitch)) best = m;
      target = best;
    } else while (Math.abs(target - k.pitch) > 6 && val(s.nearest_octave) !== false) target += target < k.pitch ? 12 : -12;
    const st = clamp(target - k.pitch, -36, 36);
    return clip(val(s.keep_length) ? D.pitchShift(k.x, c.sr, st) : D.resample(k.x, 2 ** (st / 12)), target);
  }),
  glide: each((k, s) => D.glide(k.x, num(s.from, 0, -48, 48), num(s.to, -12, -48, 48))),
  gain: each((k, s) => { const g = 10 ** (num(s.db, 0, -60, 24) / 20); return k.x.map((v) => v * g); }),
  normalize: each((k) => D.normalize(k.x)),
  fade: each((k, s, c) => D.fade(k.x, c.sr, num(s.in, 0.01, 0, 10), num(s.out, 0.05, 0, 10))),
  pluck: each((k, s, c) => D.pluck(k.x, c.sr, num(s.decay, 0.15, 0.01, 4))),
  // part of each clip: start and end as fractions (0..1), or just the first `seconds`
  trim: each((k, s, c) => {
    const a = Math.floor(num(s.start, 0, 0, 0.99) * k.x.length);
    const b = s.seconds != null ? a + Math.round(num(s.seconds, 1, 0.01, MAX_SECONDS) * c.sr) : Math.ceil(num(s.end, 1, 0.01, 1) * k.x.length);
    return D.fade(k.x.slice(a, Math.max(a + 64, Math.min(k.x.length, b))), c.sr, 0.002, 0.006);
  }),
  pad: each((k, s, c) => { const a = Math.round(num(s.before, 0, 0, 5) * c.sr), o = new Float32Array(a + k.x.length + Math.round(num(s.after, 0, 0, 5) * c.sr)); o.set(k.x, a); return o; }),
  filter: each((k, s, c) => D.filter(k.x, c.sr, val(s.type) || 'lowpass', num(s.freq, 1000, 20, 20000), num(s.q, 1, 0.1, 30), s.freq_to != null ? num(s.freq_to, 1000, 20, 20000) : null)),
  delay: each((k, s, c) => D.delay(k.x, c.sr, s.bpm != null ? stepLen(s) : num(s.time, 0.25, 0.005, 2), num(s.feedback, 0.4, 0, 0.95), num(s.mix, 0.5, 0, 1))),
  reverb: each((k, s, c) => D.reverb(k.x, c.sr, num(s.decay, 2, 0.1, 8), num(s.mix, 0.35, 0, 1))),
  distort: each((k, s) => D.distort(k.x, num(s.drive, 8, 1, 100))),
  bitcrush: each((k, s) => D.bitcrush(k.x, num(s.bits, 6, 1, 16), num(s.downsample, 4, 1, 64))),
  tremolo: each((k, s, c) => D.tremolo(k.x, c.sr, num(s.rate, 6, 0.1, 80), num(s.depth, 0.8, 0, 1))),
  vibrato: each((k, s, c) => D.vibrato(k.x, c.sr, num(s.rate, 5, 0.1, 20), num(s.depth, 0.5, 0, 4))),
  ringmod: each((k, s, c) => D.ringmod(k.x, c.sr, num(s.freq, 220, 1, 5000))),
  chorus: each((k, s, c) => D.chorus(k.x, c.sr, num(s.rate, 0.8, 0.05, 10), num(s.depth, 4, 0.2, 20), num(s.mix, 0.5, 0, 1))),
  stutter: each((k, s, c) => D.stutter(k.x, c.sr, num(s.size, 0.08, 0.005, 2), Math.round(num(s.repeats, 6, 1, 64)))),
  formula: each((k, s, c) => D.formula(k.x, c.sr, val(s.expr) || 'x')),
  chord: each(chord),
  melody: each(melody),
  // --- the list ---
  chop,
  shuffle: (list) => shuffled(list),
  sort: (list, s, c) => { const f = SORT[val(s.by)] || SORT.pitch, dir = val(s.order) === 'low' ? 1 : -1; return [...list].sort((a, b) => dir * (f(a, c) - f(b, c))); },
  take: (list, s) => {
    const n = Math.round(num(s.n, 1, 1, MAX_CLIPS)), from = val(s.from);
    return from === 'end' ? list.slice(-n) : from === 'random' ? shuffled(list).slice(0, n) : list.slice(0, n);
  },
  every: (list, s) => { const n = Math.round(num(s.n, 2, 1, 64)), o = Math.round(num(s.offset, 0, 0, 63)); return list.filter((_, i) => i % n === o % n); },
  repeat: (list, s) => { const out = []; for (let i = Math.round(num(s.times, 2, 1, 64)); i > 0 && out.length < MAX_CLIPS; i--) out.push(...list); return out; },
  flip: (list) => [...list].reverse(),
  palindrome: (list) => [...list, ...[...list].reverse().slice(1)],
  rotate: (list, s) => { const n = ((Math.round(num(s.by, 1, -999, 999)) % (list.length || 1)) + list.length) % (list.length || 1); return [...list.slice(n), ...list.slice(0, n)]; },
  vary,
  // --- many clips into one ---
  join: (list, s, c) => (list.length ? [joined(list, c, s.crossfade != null ? -num(s.crossfade, 0.02, 0, 2) : num(s.gap, 0, -2, 5))] : list),
  mix: (list, s, c) => (list.length ? [clip(D.mixAt(list.map((k) => k.x), c.sr, list.map((_, i) => i * num(s.stagger, 0, 0, 5))).map((v) => v / Math.sqrt(list.length)), list[0].pitch)] : list),
  pattern,
  loop: (list, s, c) => { if (!list.length) return list; const one = joined(list, c), t = Math.round(num(s.times, 4, 1, 64)); return [clip(D.concat(Array(t).fill(one.x), c.sr, num(s.gap, 0, -1, 5)), one.pitch)]; },
  // --- branches: each is a list of steps that starts from the current list ---
  layer: (list, s, c) => {
    const outs = (s.branches || []).slice(0, 8).map((b) => joined(sub(b, list, c), c)).filter((k) => k && k.x);
    return outs.length ? [clip(D.mixAt(outs.map((k) => k.x), c.sr).map((v) => v / Math.sqrt(outs.length)), outs[0].pitch)] : list;
  },
  seq: (list, s, c) => (s.branches || []).slice(0, 16).flatMap((b) => sub(b, list, c)),
  chance: (list, s, c) => (Math.random() < num(s.p, 0.5, 0, 1) ? sub(s.then, list, c) : s.else ? sub(s.else, list, c) : list),
  choose: (list, s, c) => (Array.isArray(s.options) && s.options.length ? sub(any(s.options), list, c) : list),
};

function runSteps(steps, list, c) {
  for (const s of steps) {
    if (!s || typeof s !== 'object') throw new Error('each step must be an object with an "op"');
    const fn = OPS[s.op];
    if (!fn) throw new Error(`unknown op "${s.op}"`);
    if (++c.count > 400) throw new Error('too many steps');
    list = fn(list, s, c).filter((k) => k && k.x && k.x.length >= 32);
    // keep the work bounded whatever the patch asks for
    if (list.length > MAX_CLIPS) list = list.slice(0, MAX_CLIPS);
    let total = 0;
    list = list.filter((k) => (total += k.x.length) <= MAX_WORK * c.sr || total === k.x.length);
    if (list.length === 1 && list[0].x.length > MAX_WORK * c.sr) list[0] = { ...list[0], x: list[0].x.slice(0, MAX_WORK * c.sr) };
  }
  return list;
}

// Run a patch over the bank. Returns the answer as samples, never longer
// than the patch's max_seconds. Throws if the patch is not well formed.
export function run(patch, bank, sr) {
  if (!patch || !Array.isArray(patch.steps)) throw new Error('a patch needs "steps": a list of steps');
  const c = { bank, sr, count: 0 };
  let list = runSteps(patch.steps, [], c);
  if (!list.length) list = pick([], {}, c); // a patch that ends with nothing still answers
  if (!list.length) return new Float32Array(0);
  let x = joined(list, c).x;
  const max = Math.round(clamp(+patch.max_seconds || DEFAULT_SECONDS, 0.2, MAX_SECONDS) * sr);
  if (x.length > max) x = D.fade(x.slice(0, max), sr, 0, Math.min(0.4, (max / sr) * 0.2));
  const peak = D.peakOf(x);
  if (peak > 0.95 || (peak > 1e-4 && peak < 0.25)) x = D.normalize(x, 0.8);
  return x;
}

// The names of the steps, in order, for showing what a patch does.
export function outline(patch) {
  const walk = (steps) => (Array.isArray(steps) ? steps : []).map((s) => {
    if (!s || !s.op) return '?';
    if (s.op === 'pick') {
      const by = val(s.by) || 'recent', n = typeof s.n === 'number' ? s.n : 1, what = s.from === 'notes' ? 'note' : 'sound';
      const adj = { recent: 'newest', oldest: 'oldest', random: 'random', pitch: s.order === 'low' ? 'lowest' : 'highest', loudness: s.order === 'low' ? 'quietest' : 'loudest',
        length: s.order === 'low' ? 'shortest' : 'longest', brightness: s.order === 'low' ? 'darkest' : 'brightest', noisiness: s.order === 'low' ? 'cleanest' : 'noisiest' }[by] || by;
      if (n >= 99) return by === 'recent' || by === 'oldest' ? (what === 'note' ? 'every note' : 'everything') : `every ${what}, ${adj} first`;
      return n > 1 ? `${n} ${adj} ${what}s` : `${adj} ${what}`;
    }
    if (s.op === 'layer' || s.op === 'seq') return `${s.op} (${(s.branches || []).map((b) => walk(b).join(' → ')).join(' | ')})`;
    if (s.op === 'chance') return `maybe (${walk(s.then).join(' → ')})`;
    if (s.op === 'choose') return `one of (${(s.options || []).map((b) => walk(b).join(' → ')).join(' | ')})`;
    if (s.op === 'vary') return `${s.do} (varied)`;
    if (s.op === 'speed' || s.op === 'pitch') { const st = typeof s.semitones === 'number' ? s.semitones : typeof s.rate === 'number' ? 12 * Math.log2(s.rate) : null; return st == null ? s.op : `${s.op} ${st > 0 ? '+' : ''}${Math.round(st * 10) / 10}`; }
    if (s.op === 'filter') return val(s.type) || 'lowpass';
    if (s.op === 'chord' && s.quality) return `${s.quality} chord`;
    return s.op;
  });
  return walk(patch && patch.steps);
}

export const START_PATCH = { max_seconds: DEFAULT_SECONDS, steps: [{ op: 'pick', by: 'recent' }] };

// What the language model is told about the language.
export const DOCS = `A patch is JSON: { "max_seconds": number (default ${DEFAULT_SECONDS}, at most ${MAX_SECONDS}), "steps": [ step, ... ] }.
A step is { "op": name, ...settings }. Steps run in order on a LIST OF CLIPS, which starts empty.
"pick" fills the list from the bank. Effect steps change every clip in the list. List steps reorder, cut up or combine the list.
Whatever is in the list at the end is joined end to end, cut to max_seconds, and played. All settings are optional and are clamped to a sane range.
Any numeric or choice setting can be written {"rand":[lo,hi]} or {"choose":[a,b,c]} to get a fresh random value each time it is used (per clip, per reply).
The patch is run again from scratch for every reply, against the bank as it is then, so "recent" always means the sound the person just made.

THE BANK. Every recording the person has made is a "phrase". Each phrase is also cut into "notes" (single hits, syllables, held pitches; typically 0.05 to 0.5 s).
The words of the instruction you are reading are themselves the newest phrase.

pick: { from: "phrases" | "notes" (default phrases), by: "recent" | "oldest" | "random" | "pitch" | "loudness" | "length" | "brightness" | "noisiness" (default recent),
        order: "high" | "low" (default high; for by pitch/loudness/length/brightness/noisiness), n: how many (default 1; 999 = all), skip: leave out the first so many,
        kind: "any" | "sounds" (recordings with no words) | "speech" (recordings with words), match: "text the words must contain", pitched: true (only clips with a clear pitch),
        add: true (append to the list instead of replacing it) }
  With by "recent" and n > 1 the clips come in the order they were recorded. by "pitch" only returns pitched clips.

EFFECTS (each clip becomes one clip):
reverse
speed { semitones | rate }            tape-style: pitch and length change together (rate 2 = octave up, half as long)
pitch { semitones }                   pitch changes, length stays
stretch { factor | seconds }          length changes (factor 2 = twice as long), pitch stays; seconds = make it exactly this long
tune { note: "C4" }                   re-pitch a pitched clip onto a note (nearest octave); or { scale, root: "D" } to snap it to the nearest note of a scale. keep_length: true keeps its length
glide { from, to }                    pitch slides between two semitone offsets across the clip (to -24 = tape stop, from -12 to 0 = scoop)
gain { db }   normalize   fade { in, out } (seconds)   pluck { decay } (percussive shape, seconds)
trim { start, end } (fractions 0..1) or { start, seconds }      pad { before, after } (seconds of silence)
filter { type: "lowpass" | "highpass" | "bandpass" | "notch", freq, q, freq_to (sweeps the cutoff across the clip) }
delay { time | bpm + division, feedback 0..0.95, mix 0..1 }      reverb { decay (seconds), mix 0..1 }
distort { drive 1..100 }   bitcrush { bits, downsample }   tremolo { rate (Hz), depth 0..1 }   vibrato { rate, depth (semitones) }
ringmod { freq }   chorus { rate, depth (ms), mix }   stutter { size (seconds), repeats }
chord { quality | semitones: [0,4,7], strum (seconds between voices), keep_length (default true) }   stacks re-pitched copies of the clip
  qualities: ${Object.keys(CHORDS).join(', ')}
melody { notes: [...], step (seconds) | bpm + division, hold (note length in steps, default 1) }   plays the clip once per note, re-pitched.
  notes are semitone offsets from the clip's own pitch (0, 4, 7, 12, -5) or note names ("C4", "Eb4"); "-" is a rest. Use for arpeggios, riffs, scales, bass lines.
formula { expr }                      your own per-sample effect. Variables: x (this sample), t (seconds), p (position 0..1), i (sample index), sr, len (clip seconds), prev (previous output), pi.
  Functions: at(q) (the input at position q, 0..1), sin cos tan tanh abs min max pow sqrt exp log floor round sign rand clip fold step saw square tri. Operators + - * / % ** < > <= >= == ? :
  e.g. "x * (sin(2*pi*8*t) > 0)" (hard gate), "at(p*p)" (starts slow, speeds up), "fold(x*4)" (wavefolder), "at(floor(p*16)/16 + (p*16 % 1)/64)" (granular freeze), "x*0.6 + prev*0.4" (smoothing)

LIST STEPS:
chop { seconds | parts, jitter 0..1 } cut every clip into equal pieces (the list becomes all the pieces)
shuffle   sort { by: "pitch" | "loudness" | "length" | "brightness", order: "high" | "low" }   take { n, from: "start" | "end" | "random" }
every { n, offset }   repeat { times } (the whole list again)   flip (the list in reverse order)   palindrome (forwards then backwards)   rotate { by }
vary { do: opName, set: settingName, values: [...] | from + to | rand: [lo, hi], with: { other settings } }
  applies an effect to each clip with a different value: the values in turn, or a ramp from first clip to last, or random.
  e.g. { op:"vary", do:"speed", set:"semitones", from:0, to:12 } makes the pieces rise an octave.

COMBINING (the list becomes one clip):
join { gap (seconds of silence between; negative overlaps) | crossfade (seconds) }
mix { stagger (seconds between entries) }        all clips on top of each other
loop { times, gap }                              the joined list, repeated
pattern { steps: "x..x..x." or [row, row, ...], step (seconds) | bpm + division (steps per beat, default 4), loops, swing 0..0.7, length (longest each hit may ring, seconds), euclid: [hits, steps] }
  a step grid: "x" a hit, "X" an accent, "o" a ghost note, "." a rest. One row uses the clips in the list in turn. With several rows, row 1 plays clip 1, row 2 clip 2, and so on (a drum machine).

BRANCHES (each branch is its own list of steps and starts from a copy of the current list; a branch can begin with its own pick):
layer { branches: [[steps], [steps]] }           the branches play at the same time
seq { branches: [[steps], [steps]] }             the branches play one after another
chance { p, then: [steps], else: [steps] }       a coin flip each reply
choose { options: [[steps], [steps], ...] }      one at random each reply

Scales for tune: ${Object.keys(SCALES).join(', ')}.`;
