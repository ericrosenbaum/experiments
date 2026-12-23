// New utterances out of old ones. Each thing you have said is kept as its
// words with their places in the recording (from align.js). It is cut only
// where a cut is safe, into runs of words; a new utterance is two or three
// runs from different things you said, put end to end.
// Pure apart from `rand`, so it runs in Node (tools/validate-speech.mjs
// measures how much of the result a speech recogniser can still make out).

// A word as it is compared: lower case, letters only.
export const plain = (w) => w.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z']/g, '').replace(/^'+|'+$/g, '');

const HOP = 0.005;
function levels(x, sr) {
  const w = Math.max(1, Math.round(sr * HOP)), n = Math.floor(x.length / w), e = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = i * w; j < (i + 1) * w; j++) s += x[j] * x[j]; e[i] = Math.sqrt(s / w); }
  return e;
}

export const SURE = 0.3; // an alignment score below this means the word was probably not said there

// One thing you said, ready for cutting. `aligned` is [{ text, t0, t1, score }]
// in order. Each word gets:
//   a, b    where to cut it out: the quietest point between it and its neighbours
//   clean   how safe it is to cut just before it (0..1; 1 at the start, or where there is a real silence)
// and the utterance gets `level`, its loudest 5 ms.
export function prepare(x, sr, aligned) {
  const e = levels(x, sr), dur = x.length / sr;
  let level = 1e-6;
  for (const v of e) level = Math.max(level, v);
  const span = (a, b) => [Math.max(0, Math.floor(a / HOP)), Math.min(e.length - 1, Math.ceil(b / HOP))];
  const quietest = (a, b) => { const [i0, i1] = span(a, b); let k = i0; for (let i = i0; i <= i1; i++) if (e[i] < e[k]) k = i; return k; };
  const loudest = (a, b) => { const [i0, i1] = span(a, b); let m = 0; for (let i = i0; i <= i1; i++) m = Math.max(m, e[i]); return m; };
  const words = aligned.map((w, index) => ({ text: w.text, key: plain(w.text), index, t0: w.t0, t1: w.t1, score: w.score }));
  words.forEach((w, i) => {
    const p = words[i - 1];
    if (!p) { w.a = Math.max(0, w.t0 - 0.08); w.clean = 1; return; }
    const k = quietest(p.t1 - 0.03, w.t0 + 0.02);
    w.a = p.b = (k + 0.5) * HOP;
    // a clean cut: the level there is well below the words on either side, and both words are surely where we think
    const dip = e[k] / Math.max(1e-9, Math.min(loudest(p.t0, p.t1), loudest(w.t0, w.t1)));
    w.clean = p.score < SURE || w.score < SURE ? 0 : Math.max(0, Math.min(1, (0.5 - dip) / 0.4));
  });
  if (words.length) words[words.length - 1].b = Math.min(dur, words[words.length - 1].t1 + 0.12);
  return { x, sr, dur, level, words };
}

// The runs an utterance can be cut into: every stretch of one to six words
// that starts and ends at a clean cut (or at the ends of the utterance), with
// a word at each end that is surely where we think it is.
// { utt, i0, i1, a, b, dur, first, last } (words i0..i1 inclusive).
export function runsOf(utt, minClean = 0.5) {
  const w = utt.words, n = w.length, runs = [];
  const cut = (i) => i === 0 || i === n || w[i].clean >= minClean;
  for (let i0 = 0; i0 < n; i0++) {
    if (!cut(i0) || w[i0].score < SURE) continue;
    for (let i1 = i0; i1 < Math.min(n, i0 + 6); i1++) {
      if (!cut(i1 + 1) || w[i1].score < SURE) continue;
      const r = { utt, i0, i1, a: w[i0].a, b: w[i1].b, first: i0 === 0, last: i1 === n - 1 };
      r.dur = r.b - r.a;
      // a word on its own must be a solid one: short words cut out alone are hard to make out
      if (r.dur < 0.2 || (i0 === i1 && (r.dur < 0.3 || w[i0].key.length < 4))) continue;
      runs.push(r);
    }
  }
  return runs;
}
export const textOf = (run) => run.utt.words.slice(run.i0, run.i1 + 1).map((w) => w.text);

const GAP = 0.07; // the pause left at a join

// A new utterance of about `seconds`, from the runs of `utts`. Returns
// { runs, dur, words: [text], joins } or null if there is too little to go on.
// `avoid` holds the keys of utterances already made and `used` counts how
// often each word has been used. Many are tried; the one kept is close to the length asked for, starts with
// the start of something, ends with the end of something, and, where it can,
// joins on a word both sides share ("... what you can" + "can do for ...").
export function compose(utts, seconds, rand = Math.random, { tries = 120, avoid = new Set(), used = new Map() } = {}) {
  const all = utts.flatMap((u) => u.runs || (u.runs = runsOf(u)));
  if (all.length < 2) return null;
  const any = (a) => a[Math.floor(rand() * a.length)];
  const firsts = all.filter((r) => r.first), lasts = all.filter((r) => r.last);
  const follows = (a, b) => a.utt === b.utt && b.i0 === a.i1 + 1; // already next to each other: nothing new
  let best = null, bs = Infinity;
  for (let t = 0; t < tries; t++) {
    const n = seconds < 1.2 ? (rand() < 0.5 ? 1 : 2) : seconds < 3 ? 2 : 2 + Math.floor(rand() * 3);
    const runs = [];
    for (let k = 0; k < n; k++) {
      const pool = k === 0 && firsts.length && rand() < 0.8 ? firsts : k === n - 1 && lasts.length && rand() < 0.8 ? lasts : all;
      runs.push(any(pool));
    }
    if (n === 1 && runs[0].first && runs[0].last) continue; // that is just a whole thing you said
    let bad = false, score = 0;
    for (let k = 1; k < n; k++) {
      const a = runs[k - 1], b = runs[k];
      if (follows(a, b) || runs.slice(0, k).some((r) => r.utt === b.utt && r.i0 <= b.i1 && b.i0 <= r.i1)) { bad = true; break; } // nothing said twice
      // a shared word at the join: the run before ends with the word that came just before the next run
      const before = b.i0 > 0 ? b.utt.words[b.i0 - 1].key : null;
      if (before && before === a.utt.words[a.i1].key) score -= 0.6;
      if (a.utt === b.utt) score += 0.25; // rather mix two things you said
    }
    if (bad) continue;
    const dur = runs.reduce((s, r) => s + r.dur, 0) + GAP * (n - 1), key = runs.map((r) => `${utts.indexOf(r.utt)}:${r.i0}`).join(' ');
    if (avoid.has(key)) continue;
    for (const r of runs) for (let i = r.i0; i <= r.i1; i++) score += 0.12 * (used.get(r.utt.words[i]) || 0); // words it has not leant on lately
    score += 0.2 * runs.filter((r) => r.i0 === r.i1).length; // longer runs hold together better than single words
    score += Math.abs(Math.log2(dur / seconds)) + (runs[0].first ? 0 : 0.3) + (runs[n - 1].last ? 0 : 0.3) + rand() * 0.3;
    if (score < bs) { bs = score; best = { runs, dur, key }; }
  }
  if (!best) return null;
  best.words = best.runs.flatMap(textOf);
  return best;
}

// The pieces to play: [{ x, sr, at, offset, dur, gain }], all brought to one loudness.
export function piecesOf(made, loud = 0.25) {
  let at = 0;
  return made.runs.map((r) => {
    const p = { x: r.utt.x, sr: r.utt.sr, utt: r.utt, at, offset: r.a, dur: r.dur, gain: Math.max(0.3, Math.min(4, loud / r.utt.level)) };
    at += r.dur + GAP;
    return p;
  });
}
