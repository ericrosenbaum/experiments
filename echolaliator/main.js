import { analyze, detectPitch, envelope, noteName } from './analysis.js';
import { MODES, choose, buildPattern, candidates, pickBest } from './respond.js';
import { textToVec, contentWords, FEEL_WORDS, NEGATORS_RE } from './lexicon.js';
import { createClap, dot } from './clap.js';
import { createSpeech } from './speech.js';

const $ = (id) => document.getElementById(id);

// ---------- settings ----------
const ALL_MODES = {
  ...MODES,
  pattern: {
    label: 'pattern',
    hint: 'Always turns your rhythm into a loop made of bits of other phrases.',
    aliases: ['pattern', 'loop', 'rhythm', 'beat'],
  },
};
const SETTINGS = [
  { key: 'pause', label: 'Pause before it answers', min: 0.2, max: 2, step: 0.05, unit: 's' },
  { key: 'variety', label: 'Variety (choose among the best N)', min: 1, max: 8, step: 1, unit: '' },
  { key: 'rhythm', label: 'How steady a rhythm must be to loop', min: 0.6, max: 1, step: 0.01, unit: '' },
  { key: 'reps', label: 'Loop repeats', min: 1, max: 16, step: 1, unit: '×' },
  { key: 'autoPattern', label: 'Join in with a loop when it hears a steady rhythm', check: true },
  { key: 'headphones', label: 'I am on headphones (keep listening while it plays)', check: true },
  { key: 'voiceCommands', label: 'Obey spoken commands', check: true },
  { key: 'clap', label: 'Use the CLAP sound-and-word model for meaning mode and feeling tags (about 160 MB download the first time)', check: true },
];
const S = Object.assign(
  { mode: 'duration', threshold: -40, pause: 0.6, variety: 3, rhythm: 0.9, reps: 4, autoPattern: true, headphones: false, voiceCommands: true, clap: false },
  JSON.parse(localStorage.getItem('echolaliator') || '{}'),
);
const save = () => localStorage.setItem('echolaliator', JSON.stringify(S));

// ---------- state ----------
let ctx, master, sr = 48000, speech = null;
const bank = [];
let nextId = 1;
let lastReply = null; // { phrase } or { pattern, source }
let respondingFrom = 0, respondingUntil = 0; // AudioContext times
let responseWallStart = 0;
const sounding = new Set(); // live BufferSources
const lit = []; // { id, from, to } for the visualisation
let levelDb = -100, livePitch = 0;
const live = new Float32Array(4096);

function setState(s) {
  $('state').textContent = s;
  $('state').className = 'state ' + s.split(' ')[0];
}
function log(html) {
  const li = document.createElement('li');
  li.innerHTML = html;
  $('log').prepend(li);
  while ($('log').children.length > 40) $('log').lastChild.remove();
}
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

// ---------- segmentation: level threshold + silence timeout ----------
class Segmenter {
  constructor(onPhrase) {
    this.onPhrase = onPhrase;
    this.reset();
  }
  reset() { this.active = false; this.chunks = []; this.pre = []; this.silent = 0; this.len = 0; }
  feed(chunk, db) {
    const loud = db > S.threshold;
    if (!this.active) {
      if (loud) {
        this.active = true;
        this.chunks = [...this.pre, chunk];
        this.len = this.chunks.reduce((n, c) => n + c.length, 0);
        this.silent = 0;
        this.startWall = performance.now() - (this.len / sr) * 1000;
        return 'start';
      }
      this.pre.push(chunk);
      if (this.pre.length > 6) this.pre.shift(); // ~60 ms of lead-in so attacks are not clipped
      return null;
    }
    this.chunks.push(chunk);
    this.len += chunk.length;
    this.silent = loud ? 0 : this.silent + chunk.length;
    if (this.silent / sr >= S.pause || this.len / sr > 30) {
      const keep = Math.max(0, this.len - this.silent + Math.round(0.12 * sr)); // drop the trailing silence
      const all = new Float32Array(this.len);
      let o = 0;
      for (const c of this.chunks) { all.set(c, o); o += c.length; }
      const startWall = this.startWall;
      this.reset();
      const samples = all.slice(0, Math.min(all.length, keep));
      if (samples.length / sr >= 0.15) this.onPhrase(samples, startWall);
      return 'end';
    }
    return null;
  }
}
const rmsDb = (c) => {
  let s = 0;
  for (let i = 0; i < c.length; i++) s += c[i] * c[i];
  return 10 * Math.log10(s / c.length + 1e-12);
};

const isResponding = () => ctx && ctx.currentTime < respondingUntil + 0.25;

const liveSeg = new Segmenter((samples, startWall) => onLivePhrase(samples, startWall));
function onMicChunk(chunk) {
  levelDb = rmsDb(chunk);
  live.copyWithin(0, chunk.length);
  live.set(chunk, live.length - chunk.length);
  if (!S.headphones && isResponding()) { liveSeg.reset(); return; } // don't record ourselves
  const ev = liveSeg.feed(chunk, levelDb);
  if (ev === 'start') setState('hearing you');
  else if (ev === 'end' && $('state').textContent === 'hearing you') setState('listening'); // too short to keep
}

// ---------- the bank ----------
function addPhrase(samples) {
  const buffer = ctx.createBuffer(1, samples.length, sr);
  buffer.copyToChannel(samples, 0);
  const p = { id: nextId++, buffer, env: envelope(samples), text: null, textVec: null, ...analyze(samples, sr) };
  bank.push(p);
  embedSound(p);
  renderBank();
  return p;
}
function removePhrase(p) {
  const i = bank.indexOf(p);
  if (i >= 0) bank.splice(i, 1);
  renderBank();
}
function setText(p, text) {
  p.text = text;
  const t = textToVec(text);
  p.textVec = t ? t.vec : null;
  embedWords(p);
  renderBank();
}
// ---------- CLAP: sounds and words in one embedding space ----------
// Optional. Each phrase gets an embedding of its sound (p.emb) and, if it has
// words, of the words (p.textEmb). A spoken or typed request is embedded as
// text and compared with the sounds directly.
let clap = null, feelEmb = null;
function initClap() {
  if (clap) return;
  clap = createClap((s) => { $('clapstatus').textContent = '· CLAP model: ' + s; });
  clap.whenReady.then(async (ok) => {
    if (!ok) return;
    feelEmb = await clap.embedText(FEEL_WORDS.map((w) => `a ${w} sound`));
    for (const p of bank) if (p.emb) p.feel = feelEmb.map((f) => dot(p.emb, f));
    renderBank();
  });
  for (const p of bank) { embedSound(p); if (p.text) embedWords(p); }
}
function embedSound(p) {
  if (!clap || clap.failed) return;
  p.embP = clap.embedAudio(p.buffer.getChannelData(0), sr).then((e) => {
    p.emb = e;
    if (feelEmb) p.feel = feelEmb.map((f) => dot(e, f));
    renderBank();
    return e;
  }).catch(() => null);
}
function embedWords(p) {
  if (!clap || clap.failed) return;
  clap.embedText([p.text]).then(([e]) => { p.textEmb = e; }).catch(() => {});
}
// Some words match every sound a little ("playful" scores high for anything),
// so a phrase is tagged with the words it matches more than the rest of the bank does.
function feelTags(p) {
  if (!p.feel) return [];
  const others = bank.filter((b) => b.feel);
  const scored = FEEL_WORDS.map((w, i) => {
    if (others.length < 4) return { w, z: p.feel[i] };
    const vals = others.map((b) => b.feel[i]), mean = vals.reduce((a, v) => a + v, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / vals.length) || 1e-6;
    return { w, z: (p.feel[i] - mean) / sd };
  }).sort((a, b) => b.z - a.z);
  return scored.slice(0, 2).filter((x) => others.length < 4 || x.z > 0.4).map((x) => x.w);
}
const within = (promise, ms) => Promise.race([promise, new Promise((r) => setTimeout(() => r(null), ms))]);

// Meaning mode with CLAP. Returns null when it cannot answer, and the
// hand-made lexicon takes over.
async function clapMeaning(q) {
  if (!clap || !clap.ready) return null;
  const cands = candidates(q, bank, lastReply && lastReply.phrase && lastReply.phrase.id).filter((c) => c.emb);
  if (!cands.length) return null;
  const feel = (p) => feelTags(p).join(', ') || 'no clear feel';
  if (q.text) {
    const said = contentWords(q.text);
    if (cands.some((c) => c.text && contentWords(c.text).some((w) => said.includes(w)))) return null; // exact word heard before: keep that simple rule
    const clean = q.text.replace(NEGATORS_RE, ' ').replace(/\s+/g, ' ').trim();
    const negate = clean !== q.text.trim() && clean.length > 0;
    const got = await within(clap.embedText([clean || q.text]).catch(() => null), 4000);
    if (!got) return null;
    const t = got[0];
    if (!negate) {
      // words that mean something close to words it has heard
      const spoken = cands.filter((c) => c.textEmb).map((c) => ({ c, s: dot(t, c.textEmb) })).sort((a, b) => b.s - a.s)[0];
      if (spoken && spoken.s >= 0.68) return { phrase: spoken.c, why: `“${clean}” ≈ “${spoken.c.text}” (${spoken.s.toFixed(2)})` };
    }
    const p = pickBest(cands, (c) => (negate ? 1 : -1) * dot(t, c.emb), S.variety);
    return { phrase: p, why: `${negate ? 'least like ' : ''}“${clean}” → sound that is ${feel(p)} (${dot(t, p.emb).toFixed(2)})` };
  }
  const e = q.emb || (q.embP && (await within(q.embP, 4000)));
  if (!e) return null;
  const p = pickBest(cands, (c) => -dot(e, c.emb), S.variety);
  return { phrase: p, why: `sounds alike (${dot(e, p.emb).toFixed(2)}): ${feel(q)} → ${feel(p)}` };
}

const facts = (p) =>
  [p.duration.toFixed(1) + 's', p.onsets.length + (p.onsets.length === 1 ? ' hit' : ' hits'),
    p.startPitch != null ? `${noteName(p.startPitch)}→${noteName(p.endPitch)}` : 'unpitched',
    p.key && p.key.name, p.bpm && p.regularity >= S.rhythm && p.bpm + ' bpm'].filter(Boolean).join(' · ');

let lastPhrase = null; // most recent live phrase, for late transcripts and "make a loop"
async function onLivePhrase(samples, startWall) {
  const p = addPhrase(samples);
  p.endWall = performance.now();
  lastPhrase = p;
  // Was someone talking during this phrase? Then wait briefly for the words.
  if (speech && speech.lastActivity > startWall - 200) {
    setState('transcribing');
    const text = await speech.waitFinal(1800);
    if (text && handleText(p, text)) return; // it was a command
  }
  respond(p);
}

// Words that arrive on their own: late for the last phrase, or a quiet command.
function onStrayFinal(text, startedAt) {
  const ours = !S.headphones && responseWallStart && startedAt > responseWallStart && isResponding();
  const cmd = S.voiceCommands && parseCommand(text);
  if (ours) { if (cmd && cmd.type === 'stop') runCommand(cmd, text); return; } // it is hearing itself
  if (lastPhrase && !lastPhrase.text && bank.includes(lastPhrase) && performance.now() - lastPhrase.endWall < 5000) {
    if (cmd) { removePhrase(lastPhrase); runCommand(cmd, text); } else setText(lastPhrase, text);
  } else if (cmd) runCommand(cmd, text);
}

// Returns true if the text was a command (and the phrase should not be answered).
function handleText(p, text) {
  const cmd = S.voiceCommands && parseCommand(text);
  if (cmd) { removePhrase(p); setState('listening'); runCommand(cmd, text); return true; }
  setText(p, text);
  return false;
}

// ---------- answering ----------
async function respond(q) {
  const wantsLoop = S.mode === 'pattern' || (S.autoPattern && q.onsets.length >= 5 && q.regularity >= S.rhythm);
  if (wantsLoop && q.onsets.length >= 3 && startPattern(q)) return;
  let r = null;
  if (S.mode === 'meaning' && clap && clap.ready) { setState('thinking'); r = await clapMeaning(q); }
  r = r || choose(S.mode === 'pattern' ? 'duration' : S.mode, q, bank, { variety: S.variety, lastReplyId: lastReply && lastReply.phrase && lastReply.phrase.id });
  if (!r) { log(`#${q.id} recorded. Nothing else to answer with yet; keep going.`); setState('listening'); return; }
  playPhrase(r.phrase);
  lastReply = { phrase: r.phrase };
  log(`<b>${ALL_MODES[S.mode].label}</b>: #${q.id} → #${r.phrase.id} <span>(${esc(r.why)})</span>`);
}

function startPattern(source, quiet) {
  const pattern = buildPattern(source, bank);
  if (!pattern) return false;
  stopAll();
  const t0 = ctx.currentTime + 0.08;
  for (let r = 0; r < S.reps; r++) {
    for (const ev of pattern.events) {
      const when = t0 + r * pattern.loopLen + ev.t;
      playSlice(ev.phrase.buffer, when, ev.offset, ev.dur);
      lit.push({ id: ev.phrase.id, from: when, to: when + ev.dur });
    }
  }
  markResponding(t0, t0 + S.reps * pattern.loopLen);
  lastReply = { pattern, source };
  if (!quiet) log(`<b>pattern</b>: #${source.id} → ${pattern.events.length} hits at ${pattern.bpm} bpm, ${S.reps}×`);
  return true;
}

function playSlice(buffer, when, offset = 0, dur = buffer.duration - offset) {
  const src = ctx.createBufferSource(), g = ctx.createGain();
  src.buffer = buffer;
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(1, when + 0.004);
  g.gain.setValueAtTime(1, when + Math.max(0.005, dur - 0.012));
  g.gain.linearRampToValueAtTime(0, when + dur);
  src.connect(g).connect(master);
  src.start(when, offset, dur);
  sounding.add(src);
  src.onended = () => sounding.delete(src);
}
function playPhrase(p) {
  stopAll();
  const when = ctx.currentTime + 0.05;
  playSlice(p.buffer, when);
  lit.push({ id: p.id, from: when, to: when + p.duration });
  markResponding(when, when + p.duration);
}
function markResponding(from, to) {
  respondingFrom = from; respondingUntil = to;
  responseWallStart = performance.now();
  setState('responding');
}
function stopAll() {
  for (const s of sounding) { try { s.stop(); } catch {} }
  sounding.clear();
  lit.length = 0;
  respondingUntil = 0;
}

// ---------- commands (spoken or typed) ----------
function parseCommand(text) {
  const t = text.toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
  const m = t.match(/^(?:mode|switch to|go to|change to)\s+(.+?)(?:\s+mode)?$/) || t.match(/^(.+?)\s+mode$/);
  if (m) {
    const key = Object.keys(ALL_MODES).find((k) => k === m[1] || ALL_MODES[k].label === m[1] || ALL_MODES[k].aliases.includes(m[1]));
    if (key) return { type: 'mode', mode: key };
  }
  if (/^(stop|stop it|quiet|be quiet|shush)$/.test(t)) return { type: 'stop' };
  if (/^(again|play (it|that) again|repeat that)$/.test(t)) return { type: 'again' };
  if (/^(loop|loop (it|that)|make (a|it a) (loop|pattern|beat))$/.test(t)) return { type: 'loop' };
  if (/^(change it|shuffle|mix it up)$/.test(t)) return { type: 'shuffle' };
  if (/^(faster|slower)$/.test(t)) return { type: 'tempo', factor: t === 'faster' ? 0.85 : 1 / 0.85 };
  if (/^(forget everything|clear everything|start over)$/.test(t)) return { type: 'clear' };
  return null;
}
function runCommand(cmd, text) {
  log(`heard command: “${esc(text)}”`);
  const musical = () => [...bank].reverse().find((p) => !p.text && p.onsets.length >= 3);
  if (cmd.type === 'mode') setMode(cmd.mode);
  else if (cmd.type === 'stop') { stopAll(); setState('listening'); }
  else if (cmd.type === 'again' && lastReply) lastReply.pattern ? startPattern(lastReply.source) : playPhrase(lastReply.phrase);
  else if (cmd.type === 'loop') { const q = musical(); if (q) startPattern(q); else log('no phrase with a rhythm to loop yet'); }
  else if (cmd.type === 'shuffle' && lastReply && lastReply.pattern) startPattern(lastReply.source);
  else if (cmd.type === 'tempo' && lastReply && lastReply.pattern) {
    const src = { ...lastReply.source, period: lastReply.pattern.period * cmd.factor };
    startPattern(src);
  } else if (cmd.type === 'clear') { stopAll(); bank.length = 0; lastReply = lastPhrase = null; renderBank(); setState('listening'); }
}

// Typed text: a command, or words to answer as if they had been spoken.
async function sayTyped(text) {
  if (!text.trim() || !ensureAudio()) return;
  const cmd = parseCommand(text);
  if (cmd) return runCommand(cmd, text);
  if (!bank.length) return log('the bank is empty: play something first');
  const q = { id: -1, text, duration: 1.5, tags: [], vec: { energy: 0.5, speed: 0.5, bright: 0.5, rough: 0.5, height: 0.5, range: 0.5, length: 0.5 } };
  const r = (await clapMeaning(q)) || choose('meaning', q, bank, { variety: S.variety });
  playPhrase(r.phrase);
  lastReply = { phrase: r.phrase };
  log(`<b>typed</b>: “${esc(text)}” → #${r.phrase.id} <span>(${esc(r.why)})</span>`);
}

// ---------- audio setup ----------
function ensureAudio() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    sr = ctx.sampleRate;
    master = ctx.createGain();
    master.connect(ctx.destination);
  }
  ctx.resume();
  return true;
}
async function start() {
  ensureAudio();
  $('start').disabled = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    await ctx.audioWorklet.addModule('capture-worklet.js');
    const node = new AudioWorkletNode(ctx, 'capture');
    ctx.createMediaStreamSource(stream).connect(node);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    node.connect(mute).connect(ctx.destination); // keeps the worklet running; silent
    node.port.onmessage = (e) => onMicChunk(e.data);
  } catch (err) {
    $('start').disabled = false;
    setState('off');
    log('could not open the microphone: ' + esc(err.message));
    return;
  }
  $('start').textContent = 'Listening';
  setState('listening');
  speech = createSpeech({
    onInterim: (t) => { $('heard').textContent = t ? `“${t}”` : ''; },
    onFinal: onStrayFinal,
    onStatus: (s) => { $('speechstatus').textContent = '· ' + s; },
  });
}

async function addFiles(files) {
  ensureAudio();
  for (const f of files) {
    const buf = await ctx.decodeAudioData(await f.arrayBuffer());
    const x = buf.getChannelData(0);
    const seg = new Segmenter((samples) => addPhrase(samples));
    const before = bank.length;
    for (let i = 0; i + 512 <= x.length; i += 512) { const c = x.slice(i, i + 512); seg.feed(c, rmsDb(c)); }
    for (let i = 0; i < (S.pause * sr) / 512 + 2; i++) seg.feed(new Float32Array(512), -120); // flush the last phrase
    log(`${esc(f.name)}: added ${bank.length - before} phrase(s)`);
  }
}

// ---------- UI ----------
function setMode(mode) {
  S.mode = mode; save();
  for (const b of $('modes').children) b.classList.toggle('on', b.dataset.mode === mode);
  $('hint').textContent = ALL_MODES[mode].hint;
}
function buildUI() {
  for (const [key, m] of Object.entries(ALL_MODES)) {
    const b = document.createElement('button');
    b.textContent = m.label; b.dataset.mode = key;
    b.onclick = () => setMode(key);
    $('modes').append(b);
  }
  setMode(ALL_MODES[S.mode] ? S.mode : 'duration');
  if (S.clap) initClap();
  for (const s of SETTINGS) {
    if (s.check) {
      const l = document.createElement('label');
      l.className = 'check';
      l.innerHTML = `<input type="checkbox"> ${s.label}`;
      l.firstChild.checked = S[s.key];
      l.firstChild.onchange = (e) => { S[s.key] = e.target.checked; save(); if (s.key === 'clap' && S.clap) initClap(); };
      $('settings').append(l);
    } else {
      const l = document.createElement('label'), i = document.createElement('input'), o = document.createElement('output');
      l.textContent = s.label;
      Object.assign(i, { type: 'range', min: s.min, max: s.max, step: s.step, value: S[s.key] });
      const show = () => { o.textContent = S[s.key] + s.unit; };
      i.oninput = () => { S[s.key] = +i.value; save(); show(); renderBank(); };
      show();
      $('settings').append(l, i, o);
    }
  }
  $('threshold').value = S.threshold;
  $('threshold').oninput = (e) => { S.threshold = +e.target.value; save(); };
  $('start').onclick = start;
  $('files').onchange = (e) => addFiles([...e.target.files]);
  $('sayform').onsubmit = (e) => { e.preventDefault(); sayTyped($('say').value); $('say').value = ''; };
  $('viz').onclick = (e) => {
    const r = $('viz').getBoundingClientRect(), k = $('viz').width / r.width;
    const x = (e.clientX - r.left) * k, y = (e.clientY - r.top) * k;
    const hit = bank.find((p) => { const c = ringPos(p); return Math.hypot(x - c.x, y - c.y) < c.r + 8; });
    if (hit && ensureAudio()) playPhrase(hit);
  };
}

function renderBank() {
  $('count').textContent = bank.length ? `${bank.length} phrases · click one to hear it` : '· empty';
  $('bank').replaceChildren(...[...bank].reverse().map((p) => {
    const d = document.createElement('div');
    d.className = 'card'; d.dataset.id = p.id;
    const bars = [...p.env].map((v, i) => `<rect x="${i}" y="${17 - v * 17}" width="0.7" height="${Math.max(0.5, v * 34)}"/>`).join('');
    const ticks = p.onsets.map((t) => `<rect x="${(t / p.duration) * 60}" y="0" width="0.25" height="34" fill="#ffb454"/>`).join('');
    d.innerHTML = `<svg viewBox="0 0 60 34" preserveAspectRatio="none" fill="${hue(p)}">${bars}${ticks}</svg>
      <div><b>#${p.id}</b> <span class="facts">${facts(p)}</span></div>
      ${p.text ? `<div class="text">“${esc(p.text)}”</div>` : ''}
      <div>${feelTags(p).map((t) => `<span class="tag feel">${t}</span>`).join('')}${p.tags.map((t) => `<span class="tag">${t}</span>`).join('')}</div>
      <button class="del" title="Remove from the bank">×</button>`;
    d.onclick = () => ensureAudio() && playPhrase(p);
    d.querySelector('.del').onclick = (e) => { e.stopPropagation(); removePhrase(p); };
    return d;
  }));
}

// ---------- visualisation ----------
// A nod to the original: a centre circle whose colour is the pitch you are
// playing and whose size is the level, surrounded by one ring per stored
// phrase, placed around the circle by pitch. Rings light up and spin when played.
const hue = (p) => (p.medPitch == null ? '#8a8d9c' : `hsl(${(((p.medPitch % 12) + 12) % 12) * 30}, 75%, 62%)`);
function ringPos(p) {
  const c = $('viz').width / 2;
  const a = (p.medPitch != null ? (p.medPitch - 36) / 60 : 0.02 + p.vec.bright * 0.1 - 0.12) * 2 * Math.PI - Math.PI / 2;
  const d = 230 + ((p.id * 67) % 230);
  return { x: c + Math.cos(a) * d, y: c + Math.sin(a) * d, r: 10 + Math.sqrt(p.duration) * 13 };
}
let pitchTick = 0;
function draw() {
  requestAnimationFrame(draw);
  const cv = $('viz'), g = cv.getContext('2d'), c = cv.width / 2;
  const now = ctx ? ctx.currentTime : 0;
  g.clearRect(0, 0, cv.width, cv.height);
  if (ctx && pitchTick++ % 3 === 0) livePitch = levelDb > S.threshold ? detectPitch(live, sr) : 0;

  const lvl = Math.max(0, Math.min(1, (levelDb + 70) / 70));
  $('level').style.width = lvl * 100 + '%';
  $('level').classList.toggle('loud', levelDb > S.threshold);

  for (const p of bank) {
    const { x, y, r } = ringPos(p);
    const playing = lit.some((l) => l.id === p.id && now >= l.from && now < l.to);
    g.lineWidth = playing ? 9 : 4;
    g.strokeStyle = hue(p);
    g.globalAlpha = playing ? 1 : 0.55;
    g.beginPath();
    if (playing) { const a = now * 7; g.arc(x, y, r, a, a + Math.PI * 1.5); } else g.arc(x, y, r, 0, 2 * Math.PI);
    g.stroke();
    if (playing) { g.globalAlpha = 0.25; g.fillStyle = hue(p); g.beginPath(); g.arc(x, y, r, 0, 2 * Math.PI); g.fill(); }
    g.globalAlpha = 0.8; g.fillStyle = '#c9cbd6'; g.font = '20px system-ui'; g.textAlign = 'center';
    g.fillText(p.text ? `“${p.text.slice(0, 18)}”` : '#' + p.id, x, y + r + 24);
  }
  g.globalAlpha = 1;
  const midi = livePitch ? 69 + 12 * Math.log2(livePitch / 440) : null;
  g.fillStyle = midi == null ? '#555866' : `hsl(${(((midi % 12) + 12) % 12) * 30}, 80%, 60%)`;
  g.beginPath(); g.arc(c, c, 24 + lvl * 150, 0, 2 * Math.PI); g.fill();
  if (midi != null) { g.fillStyle = '#111'; g.font = 'bold 34px system-ui'; g.textAlign = 'center'; g.fillText(noteName(midi), c, c + 12); }

  for (const card of $('bank').children) card.classList.toggle('playing', lit.some((l) => l.id == card.dataset.id && now >= l.from && now < l.to));
  if (ctx && $('state').textContent === 'responding' && !isResponding()) setState($('start').disabled ? 'listening' : 'off');
}

buildUI();
renderBank();
draw();
window.echolaliator = { bank, S, sayTyped, parseCommand, get clap() { return clap; } }; // for poking at from the console
