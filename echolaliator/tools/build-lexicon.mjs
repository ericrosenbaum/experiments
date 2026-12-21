// Builds chat/lexicon-en.json: the words the chat makes its sentences from.
//
//   mkdir lex && cd lex && npm i wordnet-db compromise naughty-words
//   node ../tools/build-lexicon.mjs . ../chat/lexicon-en.json
//
// Words and parts of speech come from WordNet 3.1 (Princeton University).
// A word is kept for a part of speech if WordNet's tagged texts use it that
// way a few times, which leaves the commoner words. Verbs also keep which
// sentence frames WordNet gives them (takes an object, takes "that ...",
// takes "to ..."). Verb forms (past, -ing, participle, -s) and plurals come
// from the compromise library.
// Offensive words (the naughty-words list, plus some of our own) are left out.
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
const [dir, outFile] = process.argv.slice(2);
const require = createRequire(path.resolve(dir, 'x.js'));
const nlp = require('compromise');
const dict = path.dirname(require.resolve('wordnet-db/dict/index.sense'));
const read = (f) => fs.readFileSync(path.join(dict, f), 'latin1').split('\n');

const BAD = new Set([...require('naughty-words').en, ...`kill murder rape suicide dead death die corpse slave slavery nazi genocide abuse molest torture terrorist terrorism
  drug cocaine heroin gun shoot stab strangle hang lynch racist negro bomb massacre slaughter victim cancer aids abortion prostitute whore harlot rapist
  assault execute execution holocaust incest pedophile cripple retard retarded idiot moron imbecile fat ugly stupid dumb gay homosexual lesbian jew jewish
  muslim christian catholic indian chinese negroid colored oriental savage sex sexual sexy erotic naked nude breast penis vagina buttock anus rectum urine
  feces excrement semen sperm orgasm virgin virginity seduce molestation harass harassment hate hatred kidnap hostage wound bleed blood bloody
  racial ethnic drugged idiotic insane bloodshed crippled murderous suicidal deadly killer murderer lunatic demented deformed obese addict addicted drunk drunken`.split(/\s+/)]);
const ok = (w) => /^[a-z]{2,12}$/.test(w) && !BAD.has(w) && !BAD.has(w.replace(/s$/, '')) && !BAD.has(w.replace(/(ed|ing|er)$/, ''));

// how often each word is used as each part of speech, and its senses in order
const POS = { 1: 'n', 2: 'v', 3: 'a', 4: 'r', 5: 'a' }, count = new Map(), senses = new Map();
for (const line of read('index.sense')) {
  const [key, offset, num, cnt] = line.split(' ');
  if (!cnt) continue;
  const [lemma, rest] = key.split('%'), pos = POS[rest[0]], k = lemma + ' ' + pos;
  count.set(k, (count.get(k) || 0) + +cnt);
  if (pos === 'v') { if (!senses.has(lemma)) senses.set(lemma, []); senses.get(lemma).push({ offset, num: +num, cnt: +cnt }); }
}
// proper names: their first sense is written with a capital in data.noun
const proper = new Set();
for (const line of [...read('data.noun'), ...read('data.adj')]) {
  if (line[0] === ' ' || !line) continue;
  const f = line.split(' '), n = parseInt(f[3], 16);
  for (let i = 0; i < n; i++) if (/[A-Z]/.test(f[4 + 2 * i])) proper.add(f[4 + 2 * i].toLowerCase().replace(/\(.*\)$/, ''));
}
// verb frames by synset
const frames = new Map();
for (const line of read('data.verb')) {
  if (line[0] === ' ' || !line) continue;
  const f = line.split(' | ')[0].split(' '), words = parseInt(f[3], 16);
  let i = 4 + 2 * words;
  const ptrs = +f[i]; i += 1 + 4 * ptrs;
  const n = +f[i] || 0, set = new Set();
  for (let k = 0; k < n; k++) set.add(+f[i + 2 + 3 * k]);
  frames.set(f[0], set);
}

const total = (w) => ['n', 'v', 'a', 'r'].reduce((s, p) => s + (count.get(w + ' ' + p) || 0), 0);
const keep = (w, p, min) => { const c = count.get(w + ' ' + p) || 0; return ok(w) && c >= min && c >= 0.2 * total(w); };
const lemmas = [...new Set([...count.keys()].map((k) => k.split(' ')[0]))].sort();
const AUX = new Set('be have do will can may must shall would could should might ought need dare get'.split(' '));
const NUM = new Set('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion first second third fourth fifth sixth seventh eighth ninth tenth'.split(' '));
const out = { n: [], v: [], a: [], r: [] };
for (const w of lemmas) {
  if (keep(w, 'n', 2) && !proper.has(w) && !NUM.has(w) && w.length >= 3) {
    const pl = nlp(w).tag('Noun').nouns().toPlural().text();
    out.n.push(pl && pl !== w && /^[a-z]+$/.test(pl) && !/(ness|ism)$/.test(w) ? (pl === w + 's' ? w : `${w} ${pl}`) : w + ' -'); // "-": no plural worth using
  }
  if (keep(w, 'v', 2) && !AUX.has(w)) {
    const c = nlp(w).tag('Infinitive').verbs().conjugate()[0];
    if (!c || !c.PastTense || !c.Gerund) continue;
    const forms = [c.PastTense, c.Gerund, c.Participle || c.PastTense, c.PresentTense || w + 's'];
    if (!forms.every((x) => /^[a-z]+$/.test(x))) continue;
    // frames of its commonest senses
    const ss = senses.get(w).sort((a, b) => a.num - b.num), use = ss.filter((s) => s.cnt > 0).slice(0, 3), fr = new Set();
    for (const s of use.length ? use : ss.slice(0, 1)) for (const x of frames.get(s.offset) || []) fr.add(x);
    const has = (...ns) => ns.some((x) => fr.has(x));
    const flags = (has(8, 9, 10, 11) ? 't' : '') + (has(1, 2, 22) ? 'i' : '') + (has(26) ? 'c' : '') + (has(28) ? 'f' : '') + (has(7) ? 'j' : '');
    out.v.push([w, ...forms, flags || 't'].join(' '));
  }
  if (keep(w, 'a', 2) && !proper.has(w) && !NUM.has(w) && w.length >= 3) out.a.push(w);
  if (keep(w, 'r', 2) && w.length >= 3 && (w.endsWith('ly') || (count.get(w + ' r') || 0) >= 8)) out.r.push(w);
}
fs.writeFileSync(outFile, JSON.stringify({ source: 'WordNet 3.1, Princeton University', ...Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.join('|')])) }));
console.log(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length])), fs.statSync(outFile).size, 'bytes');
