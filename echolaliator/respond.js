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
// Keep your rhythm, swap in sounds from the bank: one slice (the audio from
// one onset to the next) per hit, looped at the tempo found in your phrase.
export function buildPattern(query, bank) {
  const period = query.period || 0.5;
  const grid = period / 4;
  const first = query.onsets[0];
  const steps = [...new Set(query.onsets.map((t) => Math.round((t - first) / grid)))];
  const beats = Math.max(2, Math.ceil((steps[steps.length - 1] + 1) / 4));
  const loopLen = beats * period;

  const slices = [];
  for (const p of bank) {
    if (p.id === query.id && bank.length > 2) continue;
    p.onsets.forEach((t, i) => {
      const end = i + 1 < p.onsets.length ? p.onsets[i + 1] : p.duration;
      if (end - t > 0.05) slices.push({ phrase: p, offset: t, dur: end - t });
    });
  }
  if (!slices.length) return null;
  const events = steps.map((s, i) => {
    const sl = slices[Math.floor(Math.random() * slices.length)];
    const next = i + 1 < steps.length ? steps[i + 1] * grid : loopLen;
    return { t: s * grid, ...sl, dur: Math.min(sl.dur, (next - s * grid) * 1.5) };
  });
  return { period, loopLen, events, bpm: Math.round(60 / period) };
}
