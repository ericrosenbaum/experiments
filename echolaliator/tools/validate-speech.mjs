// Checks the speech path the way the chat uses it, on real recordings:
//   transcribe -> pin the words to the audio -> cut -> put back together -> transcribe again
// and reports how many words a second recogniser still hears.
//
//   mkdir v && cd v && npm i @huggingface/transformers@4.3.2
//   (put mono 16 kHz float32 files in v/audio/*.f32, e.g. ffmpeg -i in.wav -ac 1 -ar 16000 -f f32le audio/in.f32)
//   node ../tools/validate-speech.mjs .
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import { align, logSoftmax } from '../chat/align.js';
import { prepare, runsOf, compose, piecesOf, textOf, plain } from '../chat/utter.js';
const dir = path.resolve(process.argv[2] || '.');
const T = await import(pathToFileURL(createRequire(path.join(dir, 'x.js')).resolve('@huggingface/transformers')));
const SR = 16000;
let seed = 5; const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const norm = (s) => s.split(/\s+/).map(plain).filter(Boolean);
function wer(ref, hyp) {
  const d = Array.from({ length: ref.length + 1 }, (_, i) => [i, ...new Array(hyp.length).fill(0)]);
  for (let j = 0; j <= hyp.length; j++) d[0][j] = j;
  for (let i = 1; i <= ref.length; i++) for (let j = 1; j <= hyp.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
  return d[ref.length][hyp.length];
}
// the two models the chat uses, and a bigger one to listen to the results
const whisper = await T.pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny.en_timestamped', { dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' } });
const CTC = 'Xenova/wav2vec2-base-960h', proc = await T.AutoProcessor.from_pretrained(CTC), ctc = await T.AutoModelForCTC.from_pretrained(CTC, { dtype: 'q8' }), tok = await T.AutoTokenizer.from_pretrained(CTC);
const judge = await T.pipeline('automatic-speech-recognition', 'onnx-community/whisper-base_timestamped', { dtype: 'fp32' });
const hear = async (x) => norm((await judge(x, { language: 'en' })).text);
const vocab = tok.get_vocab(), id = (c) => (vocab instanceof Map ? vocab.get(c) : vocab[c]);

// split a recording into utterances at silences, as the chat's microphone gate would
function utterances(x) {
  const w = 80, n = Math.floor(x.length / w), e = new Float32Array(n), out = [];
  let pk = 0;
  for (let i = 0; i < n; i++) { let s = 0; for (let j = i * w; j < (i + 1) * w; j++) s += x[j] * x[j]; e[i] = Math.sqrt(s / w); pk = Math.max(pk, e[i]); }
  let a = -1, quiet = 0;
  for (let i = 0; i <= n; i++) {
    if (i < n && e[i] > pk * 0.04) { if (a < 0) a = i; quiet = 0; continue; }
    quiet++;
    if (a >= 0 && (quiet >= 60 || i === n || ((i - a) * 0.005 > 9 && quiet >= 20))) { const b = i - quiet + 1; if ((b - a) * 0.005 > 0.4) out.push(x.slice(Math.max(0, (a - 8) * w), Math.min(x.length, (b + 16) * w))); a = -1; }
  }
  return out;
}
function mix(pieces) {
  const lead = 0.15, end = Math.max(...pieces.map((p) => p.at + p.dur)), out = new Float32Array(Math.ceil((end + 2 * lead) * SR));
  for (const p of pieces) { const n = Math.round(p.dur * SR), o = Math.round(p.offset * SR), i0 = Math.round((p.at + lead) * SR), f = 128; for (let i = 0; i < n; i++) out[i0 + i] += (p.x[o + i] || 0) * p.gain * Math.min(1, i / f, (n - 1 - i) / f); }
  return out;
}
const res = {};
const add = (k, ref, hyp) => { res[k] ??= { e: 0, n: 0, perfect: 0, count: 0, ex: [] }; const e = wer(ref, hyp); res[k].e += e; res[k].n += ref.length; res[k].count++; if (!e) res[k].perfect++; if (res[k].ex.length < 8 || (k.startsWith('new') && res[k].ex.length < 60 && res[k].count % 4 === 0)) res[k].ex.push(`${ref.join(' ')}  =>  ${hyp.join(' ')}`); };

for (const f of fs.readdirSync(path.join(dir, 'audio')).filter((f) => f.endsWith('.f32'))) {
  const clip = new Float32Array(fs.readFileSync(path.join(dir, 'audio', f)).buffer.slice(0)), utts = [];
  for (const x of utterances(clip)) {
    const said = (await whisper(x, { chunk_length_s: 30 })).text.split(/\s+/).filter((w) => plain(w));
    if (!said.length) continue;
    const { logits } = await ctc(await proc(x)), [, Tn, V] = logits.dims;
    const al = align({ T: Tn, V, lp: logSoftmax(logits.data, Tn, V), id, step: x.length / SR / Tn }, said);
    if (al.some((a) => !a)) continue;
    const u = prepare(x, SR, said.map((text, i) => ({ text, ...al[i] })));
    u.runs = runsOf(u);
    utts.push(u);
    // 1. the words cut apart and put back in the same order
    add('every word cut out and put back in order', norm(said.join(' ')), await hear(mix(u.words.map((w, i) => ({ x, at: u.words[0].a * 0 + u.words.slice(0, i).reduce((t, v) => t + v.b - v.a + 0.05, 0), offset: w.a, dur: w.b - w.a, gain: 1 })))));
    // 2. cut at its clean places only, in order
    const edges = [0, ...u.words.map((w, i) => i).filter((i) => i && u.words[i].clean >= 0.5), u.words.length];
    let at = 0;
    add('cut at clean places only, put back in order', norm(said.join(' ')), await hear(mix(edges.slice(1).map((e, k) => { const a = u.words[edges[k]].a, b = u.words[e - 1].b, p = { x, at, offset: a, dur: b - a, gain: 1 }; at += b - a + 0.07; return p; }))));
  }
  const runs = utts.flatMap((u) => u.runs), words = utts.reduce((n, u) => n + u.words.length, 0);
  console.log(`${f}: ${utts.length} utterances, ${words} words, ${utts.reduce((n, u) => n + u.words.filter((w) => w.index && w.clean >= 0.5).length, 0)} clean cuts, ${runs.length} runs`);
  // 3. new utterances, as the chat makes them
  const seen = new Set();
  for (let k = 0; k < Math.min(24, runs.length * 2); k++) {
    const made = compose(utts, 1 + rand() * 3.5, rand, { avoid: seen });
    if (!made) break;
    seen.add(made.key);
    add('new utterances made by compose()', norm(made.words.join(' ')), await hear(mix(piecesOf(made))));
  }
}
console.log();
for (const [k, v] of Object.entries(res)) console.log(k.padEnd(44), `${Math.round(100 * (1 - v.e / v.n))}% of ${v.n} words heard right;`, `${v.perfect} of ${v.count} heard word for word`);
for (const [k, v] of Object.entries(res)) console.log('\n' + k + '\n  ' + v.ex.join('\n  '));
