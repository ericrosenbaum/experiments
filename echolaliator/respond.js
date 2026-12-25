// Response strategies. Each one takes the phrase you just played (query) and
// the candidates (everything else in the bank) and returns { phrase, why }.
// To try a new idea, add an entry to MODES: it shows up in the UI and can be
// selected by voice ("mode <name>").

import { noteName } from './analysis.js';
import { textToVec, contentWords } from './lexicon.js';

const AXES = ['energy', 'speed', 'bright', 'rough', 'height', 'range', 'length'];

// distance over whichever axes the target specifies
function dist(target, vec) {
  let s = 0, n = 0;
  for (const a of AXES) if (target[a] != null) { s += (target[a] - vec[a]) ** 2; n++; }
  return n ? Math.sqrt(s / n) : 1;
}
const durDist = (a, b) => Math.abs(Math.log2(a.duration / b.duration));

// Pick one of the best few, so the same input doesn't always get the same answer.
export function pickBest(cands, score, variety = 3) {
  const ranked = cands.map((p) => ({ p, s: score(p) })).sort((a, b) => a.s - b.s);
  const top = ranked.slice(0, Math.max(1, Math.min(variety, Math.floor(cands.length / 3)))); // with few to choose from, take the best
  return top[Math.floor(Math.random() * top.length)].p;
}
const fmt = (s) => s.toFixed(1) + ' s';
const feel = (p) => p.tags.join(', ') || 'plain';

export const MODES = {
  duration: {
    label: 'same length',
    hint: 'Answers with something about as long as what you played, whatever it sounds like.',
    aliases: ['length', 'duration', 'same length'],
    pick(q, cands, opt) {
      const p = pickBest(cands, (c) => durDist(q, c), opt.variety);
      return { phrase: p, why: `Same length: yours was ${fmt(q.duration)}, this one is ${fmt(p.duration)}.` };
    },
  },
  similar: {
    label: 'similar',
    hint: 'Answers with the phrase that feels most like yours (loudness, busyness, brightness, roughness, register, leaps, length).',
    aliases: ['similar', 'same', 'agree', 'like me'],
    pick(q, cands, opt) {
      const p = pickBest(cands, (c) => dist(q.vec, c.vec), opt.variety);
      return { phrase: p, why: `Similar feel: yours was ${feel(q)}; this one is ${feel(p)}.` };
    },
  },
  opposite: {
    label: 'opposite',
    hint: 'Same length, but as unlike your phrase as it can find.',
    aliases: ['opposite', 'different', 'disagree', 'contrast'],
    pick(q, cands, opt) {
      const no = { ...q.vec, length: null };
      const p = pickBest(cands, (c) => -dist(no, c.vec) + 0.25 * durDist(q, c), opt.variety);
      return { phrase: p, why: `Opposite feel: yours was ${feel(q)}; this one is ${feel(p)}.` };
    },
  },
  pitch: {
    label: 'pick up my note',
    hint: 'Answers with a phrase that starts on (or near) the note you ended on.',
    aliases: ['pitch', 'note', 'pick up', 'follow'],
    pick(q, cands, opt) {
      const pitched = cands.filter((c) => c.startPitch != null);
      if (q.endPitch == null || !pitched.length) return MODES.duration.pick(q, cands, opt);
      // octaves count as close, but the same octave is closer
      const d = (c) => {
        const semis = Math.abs(c.startPitch - q.endPitch);
        const pc = Math.min(semis % 12, 12 - (semis % 12));
        return pc + 0.1 * semis + 0.5 * durDist(q, c);
      };
      const p = pickBest(pitched, d, opt.variety);
      return { phrase: p, why: `You ended on ${noteName(q.endPitch)}; this one starts on ${noteName(p.startPitch)}.` };
    },
  },
  meaning: {
    label: 'meaning',
    hint: 'If you speak, it answers the words: "something sad", "not loud", or a word it has heard before. If you play, it answers the feel.',
    aliases: ['meaning', 'words', 'semantic', 'talk'],
    pick(q, cands, opt) {
      const said = contentWords(q.text);
      // 1. a phrase in which one of the same words was spoken
      const sharing = cands.filter((c) => c.text && contentWords(c.text).some((w) => said.includes(w)));
      if (sharing.length) {
        const p = pickBest(sharing, (c) => durDist(q, c), opt.variety);
        const w = contentWords(p.text).find((x) => said.includes(x));
        return { phrase: p, why: `You said “${w}”, and it has heard “${w}” before.` };
      }
      // 2. words that describe a feel -> the phrase closest to that feel
      const t = textToVec(q.text);
      const target = t ? t.vec : q.vec;
      const p = pickBest(cands, (c) => dist(target, c.textVec ? { ...c.vec, ...c.textVec } : c.vec), opt.variety);
      const got = p.text ? `“${p.text}”` : `a ${feel(p)} phrase`;
      return { phrase: p, why: t ? `It knows the word “${t.found.join('”, “')}” and picked ${got}.` : `No words it knows, so it matched the feel: ${got}.` };
    },
  },
  random: {
    label: 'random',
    hint: 'Anything at all.',
    aliases: ['random', 'anything', 'surprise'],
    pick(q, cands) {
      return { phrase: cands[Math.floor(Math.random() * cands.length)], why: 'Picked at random.' };
    },
  },
  echo: {
    label: 'echo',
    hint: 'Plays back exactly what you just played. Good for checking levels and segmentation.',
    aliases: ['echo', 'parrot', 'repeat', 'copy'],
    self: true,
    pick(q) { return { phrase: q, why: 'Echo: exactly what you just played.' }; },
  },
};

// Everything the answer may be drawn from: not the phrase itself, and not the
// previous answer when there is enough else to choose from.
export function candidates(query, bank, lastReplyId) {
  let cands = bank.filter((p) => p.id !== query.id);
  if (cands.length > 2 && lastReplyId != null) cands = cands.filter((p) => p.id !== lastReplyId);
  return cands;
}

export function choose(mode, query, bank, opt) {
  const m = MODES[mode] || MODES.duration;
  if (m.self) return m.pick(query, bank, opt);
  const cands = candidates(query, bank, opt.lastReplyId);
  if (!cands.length) return null;
  return m.pick(query, cands, opt);
}

// ---------- rhythm patterns ----------
// A loop in 4/4 at the tempo of your phrase, in layers:
//   kick, snare, hat: one note each from the memory (the darkest, a noisy one,
//     the brightest), played in a stock drum pattern;
//   your rhythm: the rhythm you just played, each hit a different note;
//   fill: a run of notes on the last beat of the last bar.
// Steps are sixteenth notes: 16 to a bar.
const KICKS = [[0, 4, 8, 12], [0, 8], [0, 6, 8], [0, 3, 8, 11], [0, 8, 10]];
const SNARES = [[4, 12], [4, 12], [4, 12, 15], [4, 7, 12]];
const HATS = [[0, 2, 4, 6, 8, 10, 12, 14], [2, 6, 10, 14], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [0, 2, 3, 4, 6, 8, 10, 11, 12, 14]];
const FILLS = [[12, 13, 14, 15], [12, 14, 15], [10, 12, 13, 14, 15], [13, 14, 15]];
const any = (a) => a[Math.floor(Math.random() * a.length)];

export function buildPattern(query, bank, reps = 4) {
  const period = query.period || 0.5, step = period / 4;

  const pool = [];
  for (const p of bank) {
    if (p.id === query.id && bank.length > 2) continue;
    for (const s of p.slices) if (s.dur > 0.05) pool.push({ phrase: p, ...s });
  }
  if (!pool.length) return null;

  // cast the drum kit from what is there, relative to the rest of the pool
  const byBright = [...pool].sort((a, b) => a.centroid - b.centroid);
  const q = Math.max(1, Math.ceil(pool.length / 4));
  const kick = any(byBright.slice(0, q)), hat = any(byBright.slice(-q));
  const mid = byBright.slice(q, byBright.length - q);
  const noisy = (mid.length ? mid : byBright).sort((a, b) => b.flat - a.flat);
  const snare = any(noisy.slice(0, Math.max(1, Math.ceil(noisy.length / 3))));

  // your rhythm, snapped to sixteenths, at most two bars
  const first = query.onsets[0];
  const lead = [...new Set(query.onsets.map((t) => Math.round((t - first) / step)))].filter((s) => s < 32);
  const leadBars = lead[lead.length - 1] >= 16 ? 2 : 1;
  const pitched = pool.filter((s) => s.pitch != null);
  const leadSounds = lead.map(() => any(pitched.length ? pitched : pool));

  const bars = reps * leadBars, cols = leadBars * 16;
  const patterns = { kick: any(KICKS), snare: any(SNARES), hat: any(HATS) }, fill = bars > 1 ? any(FILLS) : [];
  const fillSounds = fill.map(() => any(pool));
  const events = [];
  const hit = (bar, s, sound, gain, maxSteps) =>
    events.push({ t: (bar * 16 + s) * step, phrase: sound.phrase, offset: sound.t, dur: Math.min(sound.dur, maxSteps * step), gain });
  for (let b = 0; b < bars; b++) {
    const last = b === bars - 1 && fill.length;
    const open = (s) => !last || s < fill[0]; // the fill takes over the end of the last bar
    for (const s of patterns.kick) if (open(s)) hit(b, s, kick, 1, 4);
    for (const s of patterns.snare) if (open(s)) hit(b, s, snare, 0.8, 3);
    for (const s of patterns.hat) if (open(s)) hit(b, s, hat, s % 4 === 0 ? 0.45 : 0.3, 1.5);
    lead.forEach((s, i) => { if (Math.floor(s / 16) === b % leadBars && open(s % 16)) hit(b, s % 16, leadSounds[i], 0.85, 4); });
    if (last) fill.forEach((s, i) => hit(b, s, fillSounds[i], 0.6 + (0.4 * (i + 1)) / fill.length, 1));
  }

  // what to draw: one row per layer, `cols` sixteenth-note cells wide
  const tile = (steps, sound) => { const m = new Map(); for (let b = 0; b < leadBars; b++) for (const s of steps) m.set(b * 16 + s, sound); return m; };
  const rows = [
    { name: 'kick', cells: tile(patterns.kick, kick) },
    { name: 'snare', cells: tile(patterns.snare, snare) },
    { name: 'hat', cells: tile(patterns.hat, hat) },
    { name: 'your rhythm', cells: new Map(lead.map((s, i) => [s, leadSounds[i]])) },
  ];
  if (fill.length) rows.push({ name: 'fill', lastOnly: true, cells: new Map(fill.map((s, i) => [cols - 16 + s, fillSounds[i]])) });
  return { period, step, bpm: Math.round(60 / period), bars, cols, events, rows, total: bars * 16 * step };
}
