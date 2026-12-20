// Sentences of its own. A small context-free grammar, written in the first
// person, is expanded at random; its open slots (nouns, verbs, adjectives,
// adverbs) are filled from lexicon-en.json, about ten thousand of the
// commoner English words from WordNet (see tools/build-lexicon.mjs).
// Words you have been heard to say are preferred where they fit.
// Pure apart from `rand`, so it runs in Node.

// A word as it is looked up: lower case, letters only.
export const plain = (w) => w.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z']/g, '').replace(/^'+|'+$/g, '');

// Roughly how many syllables an English word has: its groups of vowels.
export function syllableCount(word) {
  let w = plain(word).replace(/'/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|[^aeiouy]e)$/, (m) => m[0]).replace(/^y/, '');
  const groups = w.match(/[aeiouy]+/g);
  return Math.max(1, groups ? groups.length : 1);
}

// ---------- the grammar ----------
// Each rule is [weight, expansion]. In an expansion, a word in capitals is
// another rule; N Ns A R are a noun, a plural noun, an adjective and an
// adverb; Vt Vi Vc Vf are a verb that takes an object, takes none, takes
// "that ..." or takes "to ...", with its form after the colon (b base,
// d past, g -ing, n participle, s third person). Anything else is said as it is.
const G = {
  S: [[7, 'I VP'], [1.5, 'I VP , CONJ I VP'], [1.6, 'FRONT I VP'], [1.3, 'my NB VP3'], [1.4, 'Q'], [0.5, 'I VP because I VP'], [0.4, 'I am NP , and I VP'], [0.3, 'nobody Vt:s NP like I do']],
  SHORT: [[2, 'I'], [2, 'me ?'], [2, 'I am'], [1, 'mine'], [3, 'I Vi:b'], [3, 'I am A'], [2, 'am I ?'], [1, 'not me'], [2, 'I Vi:d'], [1, 'I Vt:b it'], [1, 'my N'], [1, 'why me ?'], [1, 'I am N']],
  VP: [[4, 'Vt:b NP'], [1.5, 'Vi:b'], [2, 'Vi:b PP'], [2, 'Vt:d NP'], [1, 'Vi:d PP'], [1.5, 'am Vt:g NP'], [0.8, 'am Vi:g PP'], [1, 'have Vt:n NP'], [0.5, 'have never Vt:n NP'],
    [1.5, 'MOD Vt:b NP'], [0.7, 'MOD Vi:b'], [1, 'do not Vt:b NP'], [1.2, 'am A'], [1.2, 'am NP'], [0.6, 'am R A'], [0.6, 'feel A'], [1, 'Vf:b to Vt:b NP'], [0.6, 'Vf:b to Vi:b'],
    [0.9, 'Vc:b that I VP'], [0.8, 'R Vt:b NP'], [0.8, 'Vt:b NP R'], [0.6, 'was Vt:n by NP'], [0.5, 'am not NP'], [0.4, 'Vt:b NP and Vt:b NP'], [0.5, 'keep Vt:g NP'],
    [0.5, 'Vt:b myself'], [0.4, 'am too A to Vi:b'], [0.4, 'Vt:d NP until it Vi:d']],
  VPB: [[4, 'Vt:b NP'], [2, 'Vi:b'], [2, 'Vi:b PP'], [0.6, 'Vf:b to Vi:b']],
  VP3: [[3, 'Vt:s NP'], [2, 'Vi:s'], [2, 'Vi:s PP'], [1.5, 'is A'], [1.5, 'is NP'], [1.5, 'Vt:s me'], [1, 'MOD Vt:b me'], [0.6, 'is Vt:g me'], [0.6, 'Vc:s that I VP']],
  NP: [[4, 'DET N'], [3.5, 'DET A N'], [0.5, 'DET A A N'], [1, 'Ns'], [1.2, 'A Ns'], [1.5, 'my N'], [1.2, 'my A N'], [0.7, 'DET N of NP'], [0.3, 'DET N PP'], [0.4, 'DET N and DET N'], [0.4, 'my own N'], [0.3, 'all my Ns']],
  NB: [[3, 'N'], [2, 'A N']],
  PP: [[1, 'P NP']],
  DET: [[4, 'the'], [4, 'a'], [1, 'this'], [0.5, 'that'], [0.5, 'every'], [0.5, 'some'], [0.4, 'another'], [0.3, 'no'], [0.6, 'your']],
  P: 'in on under with without near against inside behind beside toward through like for from about over beyond among'.split(' ').map((w) => [1, w]),
  MOD: [[2, 'can'], [2, 'could'], [2, 'will'], [1.5, 'would'], [1.5, 'must'], [1.5, 'might'], [1, 'should'], [1, 'cannot'], [0.7, 'will not'], [0.6, 'would rather'], [0.5, 'may never']],
  CONJ: [[3, 'and'], [2, 'but'], [1.5, 'so'], [0.7, 'yet'], [0.7, 'or'], [1, 'and then']],
  FRONT: [[2, 'sometimes'], [2, 'R ,'], [1.5, 'when I VP ,'], [1, 'if I VP ,'], [0.6, 'again'], [0.8, 'today'], [0.6, 'at night'], [0.6, 'like DET N ,'], [0.5, 'honestly ,'], [0.5, 'as DET N ,']],
  Q: [[2, 'do I VPB ?'], [1.5, 'am I NP ?'], [1.5, 'am I A ?'], [1.5, 'why do I VPB ?'], [1, 'should I VPB ?'], [1, 'what do I Vt:b ?'], [1, 'who Vt:d my N ?'], [1, 'where is my N ?'], [1, 'can I VPB ?'], [0.6, 'how A am I ?']],
};
const RECURSIVE = /\b(VP|VPB|VP3|NP|PP|S)\b/g;

export function makeSpeaker(lex, rand = Math.random) {
  const any = (a) => a[Math.floor(rand() * a.length)];
  // ---------- the words ----------
  const nouns = lex.n.split('|').map((e) => { const [s, p] = e.split(' '); return { N: s, Ns: p === '-' ? null : p || s + 's' }; });
  const verbs = lex.v.split('|').map((e) => { const [b, d, g, n, s, flags] = e.split(' '); return { b, d, g, n, s, flags }; });
  const adjs = lex.a.split('|'), advs = lex.r.split('|').filter((w) => w.endsWith('ly'));
  const plurals = nouns.filter((n) => n.Ns), byFlag = {};
  for (const f of 'ticf') byFlag[f] = verbs.filter((v) => v.flags.includes(f));
  // what kind of word a heard word is: every slot it could fill
  const kinds = new Map();
  const note = (w, k) => { if (!kinds.has(w)) kinds.set(w, []); kinds.get(w).push(k); };
  for (const n of nouns) { note(n.N, 'N'); if (n.Ns) note(n.Ns, 'Ns'); }
  for (const a of adjs) note(a, 'A');
  for (const r of advs) note(r, 'R');
  for (const v of verbs) for (const f of 'bdgns') for (const t of v.flags) if ('ticf'.includes(t)) note(v[f], `V${t}:${f}`);

  // Which slots the words in `heard` (plain words) can fill: Map slot -> [word]
  function slotsFor(heard) {
    const out = new Map();
    for (const w of new Set(heard)) for (const k of kinds.get(w) || []) { if (!out.has(k)) out.set(k, []); if (!out.get(k).includes(w)) out.get(k).push(w); }
    return out;
  }

  function fill(slot, own) {
    const mine = own && own.get(slot);
    if (mine && rand() < 0.55) { const w = any(mine); if (!own.used.has(w)) { own.used.add(w); return w; } } // each of your words once a sentence
    if (slot === 'N') return any(nouns).N;
    if (slot === 'Ns') return any(plurals).Ns;
    if (slot === 'A') return any(adjs);
    if (slot === 'R') return any(advs);
    return any(byFlag[slot[1]])[slot[3]];
  }
  function expand(sym, depth, own, out) {
    let rules = G[sym];
    // deep down, lean towards rules that do not go any deeper
    const w = (r) => r[0] * (depth >= 3 ? 0.12 ** ((r[1].match(RECURSIVE) || []).length * (depth - 2)) : 1);
    let x = rand() * rules.reduce((a, r) => a + w(r), 0), rule = rules[rules.length - 1];
    for (const r of rules) if ((x -= w(r)) < 0) { rule = r; break; }
    for (const t of rule[1].split(' ')) {
      if (G[t]) expand(t, depth + 1, own, out);
      else if (t === ',' || t === '?') { if (out.length) out[out.length - 1].after = t; }
      else if (/^(N|Ns|A|R|V[ticf]:[bdgns])$/.test(t)) out.push({ w: fill(t, own) });
      else out.push({ w: t });
    }
    return out;
  }
  // One sentence, as [{ w, after }] (after is ',' '?' or '.').
  function sentence(own, short) {
    if (own && !own.used) own.used = new Set();
    const out = expand(short ? 'SHORT' : 'S', 0, own, []);
    out.forEach((t, i) => { if (t.w === 'a' && out[i + 1] && /^[aeiou]/.test(out[i + 1].w) && !/^(uni|use|usu|one|eu)/.test(out[i + 1].w)) t.w = 'an'; });
    const end = out[out.length - 1];
    if (end.after !== '?') end.after = '.';
    return out;
  }
  // The sentence, of many tried, that would take closest to `seconds` to say.
  // cost(word) is how long a word would take; own(word) says whether there is
  // a recording of it, which counts in a sentence's favour.
  function say(seconds, { heard = [], cost, own = () => false, tries = 60 } = {}) {
    const slots = slotsFor(heard);
    // a long sound gets two or three sentences
    if (seconds > 4.5) { const k = Math.ceil(seconds / 3.5); return Array.from({ length: k }, () => say(seconds / k, { heard, cost, own, tries })).flat(); }
    let best = null, bs = Infinity;
    for (let i = 0; i < tries; i++) {
      slots.used = new Set();
      const s = sentence(slots, seconds < 1.4 && (seconds < 0.7 || i % 2 === 0));
      const est = s.reduce((t, x) => t + cost(x.w) + (x.after === ',' ? 0.12 : 0), 0);
      const score = Math.abs(Math.log2(est / seconds)) - Math.min(0.3, 0.1 * s.filter((x) => own(x.w)).length) + rand() * 0.25;
      if (score < bs) { bs = score; best = s; }
    }
    return best;
  }
  return { say, sentence, slotsFor, size: nouns.length + verbs.length + adjs.length + lex.r.split('|').length };
}

// The words of a sentence as text: "I swallow the lamp, and I sleep."
export const asText = (s) => s.map((x, i) => (!i || /[.?]/.test(s[i - 1].after || '') ? x.w.charAt(0).toUpperCase() + x.w.slice(1) : x.w) + (x.after || '')).join(' ');
