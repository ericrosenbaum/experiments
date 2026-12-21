// How the chat answers. Every move takes the sound just made (`q`) and what
// has been kept (`bank`), and returns a plan:
//   { move, label, why, text?, events, total }
// `events` are pieces of recordings for render.js, and `total` is how long
// the answer lasts, which every move keeps close to the length of `q`.
//
// A phrase here needs: samples, duration, syl (every syllable, silences
// included, each with .phrase), sounds (the sounding ones), env, level, shape
// and words ([{ text, t, dur, phrase }], filled in later by the transcriber).
// Pure apart from `rand`, so it runs in Node.
import { isSound, unlike, envAt, noteName } from './syllables.js';
import { plain, syllableCount } from './sentences.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const LEAD = 0.004; // start a hair before an attack so it is not clipped
const semis = (n) => 2 ** (n / 12);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// `speaker` is a function returning what makeSpeaker() made, or null while the words are still loading.
export function makeMoves(rand = Math.random, speaker = () => null) {
  const any = (a) => a[Math.floor(rand() * a.length)];
  const between = (a, b) => a + rand() * (b - a);
  const chance = (p) => rand() < p;
  const shuffled = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

  // ---------- building blocks ----------
  // One syllable, placed at `at`. o: { dur, rate, gain, glide, reverse, crush }
  function piece(s, at, o = {}) {
    const rate = o.rate || 1, lead = s.cont ? 0 : Math.min(LEAD, s.t);
    const dur = Math.min(o.dur ?? Infinity, (s.dur + lead) / rate);
    return { x: s.phrase.samples, p: s.phrase, at: Math.max(0, at - lead), offset: s.t - lead, dur, rate, gain: o.gain ?? 1, pitch: s.pitch ?? null, soft: !!s.cont,
      glide: o.glide, reverse: o.reverse, crush: o.crush };
  }
  // How much to turn a piece up or down so it is as loud as `target`.
  const level = (s, target) => clamp(target / Math.max(1e-4, s.peak), 0.25, 6);
  // How loud the answer should be at time t (0..total): the shape of your sound.
  const shapeOf = (q, total) => (t) => q.level * Math.max(0.45, envAt(q.env, (t / Math.max(0.01, total)) * q.duration));
  // A glide of n semitones over the last (1 - from) of a piece plays the recording at this many times its speed, on average.
  const glideFactor = (from, n) => from + (1 - from) * (n ? (semis(n) - 1) / ((n * Math.LN2) / 12) : 1);
  // Stretches of one recording played one after the other, each with its own
  // treatment: [{ a, b, rate, glide, reverse, crush, gain }] (a, b in seconds).
  function run(p, parts, at = 0) {
    const events = [];
    let t = at;
    parts.forEach((part, i) => {
      const rate = part.rate || 1, f = part.glide ? glideFactor(part.glide[0], part.glide[1]) : 1;
      const dur = (part.b - part.a) / (rate * f), lap = i && !part.hard ? Math.min(0.01, part.a) : 0; // overlap the joins a little, so there is no dip
      events.push({ x: p.samples, p, at: t - lap, offset: part.a - lap * rate, dur: dur + lap, rate, gain: part.gain ?? 1, pitch: part.pitch ?? p.medPitch ?? null, soft: lap > 0,
        glide: part.glide, reverse: part.reverse, crush: part.crush });
      t += dur + (part.then || 0);
    });
    return { events, total: t };
  }
  const soundsOf = (bank, q) => bank.filter((p) => p !== q).flatMap((p) => p.sounds);
  const start = (q) => (q.sounds.length ? q.sounds[0].t : 0);
  // The piece most like `s` among `pool`, not leaning on the same piece every time.
  function nearest(s, pool, used) {
    let best = null, bd = Infinity;
    for (const c of pool) {
      const d = unlike(s, c) + 0.6 * (used.get(c) || 0) + rand() * 0.25;
      if (d < bd) { bd = d; best = c; }
    }
    used.set(best, (used.get(best) || 0) + 1);
    return best;
  }
  // `c` standing in for `s`: moved towards its pitch (a little), no longer than it, as loud as it.
  function standIn(s, c, at) {
    const rate = s.cls === 'tone' && c.cls === 'tone' ? semis(clamp(s.pitch - c.pitch, -4, 4)) : 1;
    return piece(c, at, { rate, dur: s.dur, gain: level(c, s.peak) });
  }
  const last = (events) => events.reduce((m, e) => (isAudible(e) && (!m || e.at >= m.at) ? e : m), null);
  const isAudible = (e) => e.dur > 0.03;
  const endOf = (events) => Math.max(0, ...events.map((e) => e.at + e.dur));

  // ---------- the moves ----------
  const M = {};

  M.echo = (q) => {
    const r = run(q, [{ a: 0, b: q.duration }]);
    return { ...r, label: 'Echo', why: 'Your first sound. It has nothing else to say yet, so it says it back.' };
  };

  // Your sound, built again out of pieces of other sounds.
  M.imitate = (q, bank) => {
    const pool = soundsOf(bank, q);
    if (!pool.length || !q.sounds.length) return null;
    const used = new Map(), t0 = start(q);
    const events = q.sounds.map((s) => standIn(s, nearest(s, pool, used), s.t - t0));
    const from = new Set([...used.keys()].map((c) => c.phrase));
    return { events, total: q.duration - t0, twist: true, label: 'Imitation',
      why: `Your sound, made again from ${plural(events.length, 'piece')} of ${plural(from.size, 'older sound')}: a tone where you had a tone, a noise where you had a noise, in your timing.` };
  };

  // Your own syllables in another order. Silences stay where they were.
  M.shuffle = (q) => {
    const n = q.sounds.length;
    if (n < 2) return null;
    const ident = q.sounds.map((_, i) => i);
    let order, how;
    const r = rand();
    if (n === 2 || r < 0.3) { order = [...ident].reverse(); how = 'back to front'; }
    else if (r < 0.5) { const k = 1 + Math.floor(rand() * (n - 1)); order = ident.map((_, i) => (i + k) % n); how = 'starting from the middle'; }
    else { do order = shuffled(ident); while (order.every((v, i) => v === i)); how = 'in a new order'; }
    const events = [];
    let t = 0, k = 0;
    for (const s of q.syl) {
      if (!isSound(s)) { t += s.dur; continue; }
      const src = q.sounds[order[k++]];
      events.push(piece(src, t));
      t += src.dur;
    }
    return { events, total: t, twist: true, label: 'Rearranged',
      why: `Your ${plural(n, 'syllable')} ${how}: ${order.map((i) => i + 1).join(' ')}.` };
  };

  // Part yours, part something older.
  M.splice = (q, bank) => {
    const others = bank.filter((p) => p !== q && p.sounds.length);
    if (!others.length || !q.sounds.length) return null;
    const t0 = start(q), n = q.sounds.length;
    if (n >= 3 && chance(0.6)) {
      // every other syllable is swapped for one from one or two other sounds
      const partners = shuffled(others).slice(0, chance(0.5) ? 2 : 1), pool = partners.flatMap((p) => p.sounds), used = new Map(), odd = chance(0.5) ? 1 : 0;
      const events = q.sounds.map((s, i) => (i % 2 === odd ? standIn(s, nearest(s, pool, used), s.t - t0) : piece(s, s.t - t0)));
      return { events, total: q.duration - t0, twist: true, label: 'Spliced',
        why: `Every other syllable is yours. The ones between come from ${plural(partners.length, 'older sound')}.` };
    }
    // the front of yours, then the back of another
    const cutAt = n >= 2 ? q.sounds.reduce((b, s) => (Math.abs(s.t - q.duration * 0.5) < Math.abs(b.t - q.duration * 0.5) && s.index > q.sounds[0].index ? s : b), q.sounds[1]).t : t0 + (q.duration - t0) * 0.5;
    const room = q.duration - cutAt, head = run(q, [{ a: t0, b: cutAt }]);
    const longEnough = others.filter((o) => o.duration - o.sounds[0].t >= room * 0.8), p = any(longEnough.length ? longEnough : others);
    // the last stretch of the other sound that fits (a short one goes round again)
    let from = p.sounds[0].t;
    for (const s of p.sounds) if (p.duration - s.t >= room * 0.8) from = s.t;
    const tail = { events: [], total: head.total };
    while (tail.total < head.total + room * 0.85) {
      const left = head.total + room - tail.total, r = run(p, [{ a: from, b: Math.min(p.duration, from + left), gain: clamp(q.level / p.level, 0.4, 3) }], tail.total);
      tail.events.push(...r.events); tail.total = r.total + 0.02;
    }
    return { events: [...head.events, ...tail.events], total: tail.total, twist: true, label: 'Spliced',
      why: 'It starts as your sound and ends as an older one.' };
  };

  // Your sound with some of it a little too high or too low.
  M.mock = (q) => {
    const n = (chance(0.65) ? 1 : -1) * any([1, 2, 2, 3]), D = q.duration, s = q.sounds;
    let a = 0, b = D, where = 'all of it';
    const r = rand();
    if (s.length >= 2 && r < 0.5) { const from = s.filter((x) => x.t > D * 0.35); a = (from.length ? from[0] : s[s.length - 1]).t; where = 'the end of it'; }
    else if (s.length >= 3 && r < 0.75) { const k = s[1 + Math.floor(rand() * (s.length - 2))]; a = k.t; b = k.t + k.dur; where = 'one syllable in the middle'; }
    else if (s.length < 2 && D > 0.4 && r < 0.7) { a = D * between(0.4, 0.6); where = 'the second half'; }
    const parts = [{ a: 0, b: a }, { a, b, rate: semis(n) }, { a: b, b: D }].filter((x) => x.b - x.a > 0.02);
    return { ...run(q, parts), label: 'Mockery',
      why: `Your sound again with ${where} ${plural(Math.abs(n), 'semitone')} too ${n > 0 ? 'high' : 'low'}.` };
  };

  // Your sound turned into a question: it slides up at the end. If yours
  // already went up, it comes back down, like an answer.
  M.question = (q) => {
    const D = q.duration, s = q.sounds, lastS = s[s.length - 1];
    const tones = s.filter((x) => x.cls === 'tone'), lastTone = tones[tones.length - 1];
    const rising = lastTone && lastTone === lastS && (lastTone.contour === 'rise' || (tones.length >= 2 && lastTone.pitch - tones[tones.length - 2].pitch > 1.5));
    const n = rising ? -between(3, 5) : between(3, 6);
    let a = lastS ? lastS.t : D * 0.6;
    if (D - a < 0.14) a = Math.max(0, D - Math.max(0.14, D * 0.35));
    if (D - a > 0.6) a = D - 0.45;
    const parts = [{ a: 0, b: a }, { a, b: D, glide: [0.15, n] }].filter((x) => x.b - x.a > 0.02);
    return { ...run(q, parts), label: rising ? 'An answer.' : 'A question?',
      why: rising ? 'Yours went up at the end, like a question. So it says it back going down, like an answer.' : 'Your sound again, sliding up at the end to make it a question.' };
  };

  // One syllable caught and said a few times before it gets going.
  M.stutter = (q) => {
    const D = q.duration, s = q.sounds;
    if (!s.length) return null;
    const early = s.filter((x) => x.t < D * 0.6), k = chance(0.6) ? s[0] : any(early.length ? early : s);
    const budget = 0.12 * D + 0.06;
    let n = 2 + Math.floor(rand() * 3), bit = clamp(k.dur * 0.5, 0.05, 0.13);
    while (n > 2 && n * bit * 1.12 > budget) n--;
    if (n * bit * 1.12 > budget) bit = Math.max(0.035, budget / (n * 1.12));
    const climb = chance(0.3) ? any([1, -1]) : 0, parts = [];
    if (k.t > 0.02) parts.push({ a: 0, b: k.t });
    for (let i = 0; i < n; i++) parts.push({ a: k.t, b: k.t + bit * semis(climb * (i - n)), rate: semis(climb * (i - n)), then: bit * 0.12, hard: true });
    // what the repeats add is mostly taken back off the end
    const over = Math.max(0, n * bit * 1.12 - 0.08 * D);
    parts.push({ a: k.t, b: Math.max(k.t + 0.6 * (D - k.t), D - over), hard: true });
    return { ...run(q, parts), label: 'Stutter',
      why: `It gets stuck on your ${s.length > 1 ? ordinal(s.indexOf(k) + 1) + ' syllable' : 'sound'}, ${plural(n, 'time')}${climb ? (climb > 0 ? ', climbing' : ', sinking') : ''}, before it gets it out.` };
  };

  // Your sound through a machine that is not working properly.
  M.glitch = (q) => {
    const sr = q.sr || 48000, events = [], did = new Map();
    const chunks = [];
    for (const s of q.sounds) {
      const k = Math.max(1, Math.round(s.dur / 0.22));
      for (let j = 0; j < k; j++) chunks.push({ a: s.t + (j * s.dur) / k, b: s.t + ((j + 1) * s.dur) / k, pitch: s.pitch, first: j === 0 });
    }
    if (!chunks.length) return null;
    const KINDS = [['plain', 0.3], ['retrigger', 0.25], ['backwards', 0.15], ['crushed', 0.12], ['slowing down', 0.08], ['skipping', 0.07], ['dropped', chunks.length >= 3 ? 0.04 : 0]];
    const draw = () => { let r = rand() * KINDS.reduce((a, k) => a + k[1], 0); for (const [name, w] of KINDS) if ((r -= w) < 0) return name; return 'plain'; };
    let kinds = chunks.map(draw);
    if (kinds.every((k) => k === 'plain' || k === 'dropped')) kinds[Math.floor(rand() * kinds.length)] = any(['retrigger', 'backwards', 'crushed']);
    chunks.forEach((c, i) => {
      const len = c.b - c.a, kind = kinds[i], base = { x: q.samples, p: q, at: c.a, offset: c.a, dur: len, rate: 1, gain: 1, pitch: c.pitch ?? null, soft: !c.first };
      if (kind !== 'plain') did.set(kind, (did.get(kind) || 0) + 1);
      if (kind === 'dropped') return;
      if (kind === 'retrigger') {
        const g = clamp(len / (3 + Math.floor(rand() * 4)), 0.022, 0.07), k = Math.max(2, Math.floor(len / g)), step = any([0, 0, 1, -1, 2]);
        for (let j = 0; j < k; j++) events.push({ ...base, at: c.a + j * g, dur: g, rate: semis(step * j), soft: false });
      } else if (kind === 'backwards') events.push({ ...base, reverse: true, soft: true });
      else if (kind === 'crushed') events.push({ ...base, crush: Math.max(2, Math.round(sr / between(3500, 7000))) });
      else if (kind === 'slowing down') events.push({ ...base, glide: [0, -between(7, 12)] });
      else if (kind === 'skipping') { const o = any(chunks); events.push({ ...base, dur: len * 0.5 }, { ...base, at: c.a + len * 0.5, offset: o.a, dur: Math.min(len * 0.5, o.b - o.a), pitch: o.pitch ?? null, soft: true }); }
      else events.push(base);
    });
    const t0 = start(q);
    for (const e of events) e.at -= t0;
    return { events, total: q.duration - t0, label: 'Glitch',
      why: `Your sound, broken: ${[...did.keys()].map((k) => (k === 'retrigger' ? 'bits stuck repeating' : k === 'backwards' ? 'bits backwards' : k === 'crushed' ? 'bits crushed' : k === 'skipping' ? 'a skip' : k === 'dropped' ? 'a bit missing' : 'a bit slowing down')).join(', ')}.` };
  };

  // A sentence in no language: syllables from many sounds, grouped into words,
  // with the rise and fall of your sound.
  M.gibberish = (q, bank) => {
    const pool = bank.flatMap((p) => p.sounds), phrases = new Set(pool.map((s) => s.phrase));
    if (pool.length < 4 || q.duration < 0.6) return null;
    const tones = pool.filter((s) => s.cls === 'tone'), noises = pool.filter((s) => s.cls !== 'tone');
    const D = q.duration - start(q), loud = shapeOf(q, D), events = [], count = new Map();
    const draw = (from, prev) => {
      const ok = from.filter((s) => (count.get(s) || 0) < 2 && (phrases.size < 2 || !prev || s.phrase !== prev.phrase));
      const s = any(ok.length ? ok : from);
      count.set(s, (count.get(s) || 0) + 1);
      return s;
    };
    const drift = tones.length ? between(1, 2.5) : 0; // the pitch sinks a little over a sentence
    let t = 0, prev = null, words = 0, syllables = 0;
    while (t < D - 0.12) {
      const inWord = 1 + Math.floor(rand() * 3);
      for (let i = 0; i < inWord && t < D - 0.1; i++) {
        const rate = semis(0.5 * drift - drift * (t / D));
        // sometimes a short noise leads into the tone, as a consonant leads into a vowel
        if (noises.length && tones.length && chance(0.35)) {
          const c = draw(noises, prev), d = Math.min(c.dur, between(0.04, 0.08));
          events.push(piece(c, t, { dur: d, gain: level(c, loud(t)) * 0.8 }));
          t += d * 0.85;
        }
        const s = draw(tones.length && (chance(0.85) || !noises.length) ? tones : noises, prev);
        const d = Math.min(s.dur / rate, between(0.11, 0.24), Math.max(0.06, D - t));
        events.push(piece(s, t, { dur: d, rate, gain: level(s, loud(t)) }));
        t += d; prev = s; syllables++;
      }
      words++;
      t += chance(0.15) ? between(0.14, 0.24) : between(0.03, 0.08);
    }
    const end = last(events);
    if (end && !end.glide) end.glide = [0.3, -2]; // and falls at the full stop
    return { events, total: Math.max(endOf(events), Math.min(D, t)), twist: true, label: 'Gibberish',
      why: `A sentence in no language: ${plural(syllables, 'syllable')} from ${plural(new Set([...count.keys()].map((s) => s.phrase)).size, 'sound')}, grouped into ${plural(words, 'word')}, loud and soft where yours was.` };
  };

  // Words you have said, from different times, put next to each other.
  M.salad = (q, bank) => {
    const words = bank.flatMap((p) => p.words || []).filter((w) => w.dur >= 0.06);
    if (words.length < 4 || q.duration < 0.7) return null;
    const D = q.duration, loud = shapeOf(q, D), events = [], said = [];
    let t = 0, prev = null, tries = 0;
    while (t < D * 0.95 && tries++ < 200) {
      const w = any(words);
      if (prev && (w === prev || plain(w.text) === plain(prev.text) || (w.phrase === prev.phrase && w.index === prev.index + 1))) continue; // never two words that were already together
      if (t + w.dur > D * 1.15 && said.length >= 2) { if (tries > 60) break; continue; }
      events.push(wordEvent(w, t, loud(t)));
      said.push(w); t += w.dur + between(0.02, 0.07); prev = w;
    }
    if (said.length < 2) return null;
    const from = new Set(said.map((w) => w.phrase)).size;
    return { events, total: endOf(events), twist: true, label: 'Your words', text: sentence(said.map((w) => (w.index === 0 && plain(w.text) !== 'i' ? w.text.toLowerCase() : w.text))),
      why: `${plural(said.length, 'word')} you said, from ${plural(from, 'different time')}, in an order of its own.` };
  };
  function wordEvent(w, at, target) {
    const pad = Math.min(0.015, w.t);
    return { x: w.phrase.samples, p: w.phrase, at, offset: w.t - pad, dur: w.dur + pad + 0.02, rate: 1, gain: clamp(target / Math.max(1e-4, w.phrase.level), 0.4, 4), pitch: w.phrase.medPitch ?? null, soft: true };
  }

  // A sentence of its own (see sentences.js), about as long as your sound,
  // said with what it has: your recording of a word where you have said that
  // word, and otherwise a made-up word with one of your syllables for each
  // syllable. The same made-up word is used each time a word comes round, so
  // it builds up a vocabulary.
  M.sentence = (q, bank, st) => {
    const sp = speaker(), pool = bank.flatMap((p) => p.sounds).filter((s) => s.dur >= 0.04);
    if (!sp || !pool.length) return null;
    const words = bank.flatMap((p) => p.words || []).filter((w) => w.dur >= 0.06), have = new Map();
    for (const w of words) { const k = plain(w.text); if (!have.has(k)) have.set(k, []); have.get(k).push(w); }
    const find = (w) => have.get(plain(w)) || null;
    const D = q.duration, tones = pool.filter((s) => s.cls === 'tone'), loud = shapeOf(q, D);
    const said = sp.say(D, { heard: [...have.keys()], own: (w) => !!find(w), cost: (w) => (find(w) ? find(w)[0].dur : syllableCount(w) * 0.16) + 0.05 });
    const build = said.map((x) => {
      const hit = find(x.w);
      if (hit) return { word: any(hit), x };
      const key = plain(x.w);
      let made = st.dict.get(key);
      if (!made || made.some((s) => !bank.includes(s.phrase))) {
        made = Array.from({ length: syllableCount(x.w) }, () => (tones.length && chance(0.85) ? any(tones) : any(pool)));
        st.dict.set(key, made);
        if (st.dict.size > 400) st.dict.delete(st.dict.keys().next().value);
      }
      return { made, x };
    });
    // how long it would take, and how much to hurry the made-up words to fit
    const gapAfter = (b) => (b.x.after === ',' ? 0.16 : b.x.after && b !== build[build.length - 1] ? 0.3 : 0.05);
    const len = (b) => (b.word ? b.word.dur : b.made.reduce((t, s) => t + Math.min(s.dur, 0.2), 0));
    const raw = build.reduce((t, b) => t + len(b) + gapAfter(b), 0), fixed = build.reduce((t, b) => t + (b.word ? b.word.dur : 0) + gapAfter(b), 0);
    const k = raw > D * 1.1 && raw > fixed ? clamp((D * 1.1 - fixed) / (raw - fixed), 0.4, 1) : 1;
    const events = [];
    let t = 0;
    const bend = (asks) => { const end = last(events); if (end) end.glide = asks ? [0.2, 5] : [0.3, -2]; };
    build.forEach((b, i) => {
      // now and then it trips over the first word
      if (i === 0 && D > 1.2 && chance(0.12)) for (let j = 0; j < 2; j++) { const s = b.word ? null : b.made[0], d = 0.08; events.push(s ? piece(s, t, { dur: d, gain: level(s, loud(t)) }) : { ...wordEvent(b.word, t, loud(t)), dur: d }); t += d + 0.03; }
      if (b.word) { events.push(wordEvent(b.word, t, loud(t))); t += b.word.dur; }
      else for (const s of b.made) { const d = Math.max(0.05, Math.min(s.dur, 0.2) * k); events.push(piece(s, t, { dur: d, gain: level(s, loud(t)) })); t += d; }
      if (b.x.after === '?' || b.x.after === '.') bend(b.x.after === '?'); // up for a question, down for a full stop
      t += gapAfter(b);
    });
    const found = build.filter((b) => b.word).length;
    return { events, total: endOf(events), label: 'It says', twist: !said.some((x) => x.after === '?'), said: said.map((x, i) => ({ text: x.w, after: x.after, own: !!build[i].word })),
      why: found ? `A sentence of its own. ${plural(found, 'word')} in it ${found === 1 ? 'is' : 'are'} your own voice saying that word; the rest are made-up words, one of your syllables for each syllable.`
        : 'A sentence of its own, in made-up words: one of your syllables for each syllable. A word keeps its made-up sound each time it comes round.' };
  };

  // ---------- a twist on top ----------
  // Now and then the end of an answer is bent as well.
  function twist(plan, q) {
    if (!plan.twist || !chance(0.3)) return plan;
    const end = last(plan.events);
    if (!end) return plan;
    if (chance(0.5)) {
      end.glide = [0.25, between(3, 5)];
      plan.why += ' And it goes up at the end, like a question.';
    } else {
      const n = any([-2, -1, 2, 3]), from = plan.total * 0.6;
      let any1 = false;
      for (const e of plan.events) if (e.at >= from) { e.rate *= semis(n); any1 = true; }
      if (any1) plan.why += ` And the end is ${plural(Math.abs(n), 'semitone')} too ${n > 0 ? 'high' : 'low'}.`;
    }
    return plan;
  }

  // ---------- which move ----------
  // Decided by what the sound was: its envelope shape and its sequence of
  // tones, noises and silences. `st` is { recent, dict }.
  function choose(q, bank, st) {
    // nearly always, a sentence
    if (speaker() && rand() < 0.85) { const plan = M.sentence(q, bank, st); if (plan && plan.events.length) return finish(twist(plan, q), 'sentence', st, q); }
    if (bank.length <= 1 && !st.recent.length) return finish(M.echo(q), 'echo', st, q);
    const s = q.sounds, n = s.length, tones = s.filter((x) => x.cls === 'tone').length, noises = n - tones;
    const others = soundsOf(bank, q).length, words = bank.reduce((k, p) => k + (p.words ? p.words.length : 0), 0);
    const shape = q.shape, speechy = n >= 3 && tones >= 2 && noises >= 1;
    const w = {
      imitate: others ? (n >= 2 ? 3 : 1.5) : 0,
      shuffle: n >= 3 ? 3 : n === 2 ? 1 : 0,
      splice: others ? (n >= 2 ? 2.5 : 1) : 0,
      mock: tones ? 2 : 0.7,
      question: tones ? 2 : 0.5,
      stutter: 1.8,
      glitch: 1.5,
      gibberish: others >= 3 ? 2 : 0,
      salad: words >= 4 ? 3 : 0,
    };
    // the shape of the sound leans it one way or another
    if (shape === 'blip' || shape === 'struck') { w.stutter *= 2.2; w.glitch *= 1.5; w.imitate *= 1.3; w.question *= 0.6; }
    if (shape === 'steady' || shape === 'swelling') { w.question *= 1.8; w.mock *= 1.5; w.glitch *= 1.6; }
    if (shape === 'bursts') { w.imitate *= 1.6; w.shuffle *= 1.5; w.splice *= 1.3; }
    if (shape === 'rippling' || shape === 'arched') { w.gibberish *= 1.6; w.shuffle *= 1.3; w.mock *= 1.3; }
    if (speechy) { w.gibberish *= 1.5; w.salad *= 1.5; }
    if (tones === 0) { w.salad *= 0.4; w.gibberish *= 0.6; }
    st.recent.forEach((m, i) => { if (w[m]) w[m] *= i === st.recent.length - 1 ? 0.2 : 0.55; });
    const names = Object.keys(w).filter((k) => w[k] > 0);
    for (let tries = 0; tries < 6 && names.length; tries++) {
      let r = rand() * names.reduce((a, k) => a + w[k], 0), name = names[names.length - 1];
      for (const k of names) if ((r -= w[k]) < 0) { name = k; break; }
      const plan = M[name](q, bank, st);
      if (plan && plan.events.length) return finish(twist(plan, q), name, st, q);
      names.splice(names.indexOf(name), 1);
    }
    return finish(M.mock(q), 'mock', st, q);
  }
  function finish(plan, name, st, q) {
    plan.move = name;
    st.recent.push(name);
    if (st.recent.length > 2) st.recent.shift();
    plan.total = Math.max(plan.total, endOf(plan.events));
    return plan;
  }

  return { ...M, choose, twist };
}

export const newState = () => ({ recent: [], dict: new Map() });
const ordinal = (n) => ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'][n - 1] || n + 'th';
const sentence = (ws) => { const s = ws.map((w) => w.replace(/[.,!?;:]+$/g, '')).join(' '); return s.charAt(0).toUpperCase() + s.slice(1) + '.'; };
export { noteName };
