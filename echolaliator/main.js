import { analyze, detectPitch, noteName, hzToMidi, NOTE_NAMES } from './analysis.js';
import { MODES, choose, buildPattern, candidates, pickBest } from './respond.js';
import { textToVec, contentWords, FEEL_WORDS, NEGATORS_RE } from './lexicon.js';
import { createClap, dot } from './clap.js';
import { createSpeech } from './speech.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// ---------- modes and settings ----------
const ALL_MODES = {
  ...MODES,
  pattern: {
    hint: 'Play a rhythm. It builds a beat at your tempo from notes it has kept: a kick, snare and hat, your own rhythm on top, and a fill to finish.',
    aliases: ['pattern', 'loop', 'rhythm', 'beat', 'loop my rhythm'],
  },
};
const LABELS = {
  duration: 'Same length', similar: 'Similar', opposite: 'Opposite', meaning: 'By meaning', pattern: 'Loop',
  pitch: 'Pick up my note', random: 'Random', echo: 'Echo',
};
const ORDER = ['duration', 'similar', 'opposite', 'meaning', 'pattern', 'pitch', 'random', 'echo'];
const SETTINGS = [
  { key: 'minDur', label: 'Ignore sounds shorter than', min: 0.1, max: 1, step: 0.05, unit: ' s' },
  { key: 'minLoud', label: 'Ignore sounds that never get this far above the mic threshold', min: 0, max: 20, step: 1, unit: ' dB' },
  { key: 'pause', label: 'How long a silence ends your phrase (and it answers)', min: 0.2, max: 2, step: 0.05, unit: ' s' },
  { key: 'variety', label: 'Variety: choose among its best N matches', min: 1, max: 8, step: 1, unit: '' },
  { key: 'reps', label: 'How many times round a loop goes (a fill ends the last one)', min: 1, max: 16, step: 1, unit: '×' },
  { key: 'rhythm', label: 'How steady a rhythm must be before it joins in (1 = metronome)', min: 0.8, max: 1, step: 0.01, unit: '' },
  { key: 'autoPattern', label: 'Join in with a loop whenever it hears a steady rhythm, in any mode', check: true },
  { key: 'headphones', label: 'I am wearing headphones (keep listening while it plays)', check: true },
  { key: 'voiceCommands', label: 'Obey voice commands', check: true },
];
const DEFAULTS = { mode: 'duration', threshold: -40, minDur: 0.3, minLoud: 6, pause: 0.6, variety: 3, rhythm: 0.95, reps: 4, autoPattern: true, headphones: false, voiceCommands: true, showHow: true, showCheat: true };
const STORE = 'echolaliator-v4'; // bump when defaults change, so old saved settings do not linger
const S = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(STORE) || '{}'));
const save = () => localStorage.setItem(STORE, JSON.stringify(S));

// ---------- state ----------
let ctx, master, sr = 48000, speech = null, started = false;
const bank = [];
let nextId = 1;
let lastReply = null; // { phrase } or { pattern, source }
let respondingUntil = 0; // AudioContext time
let responseWallStart = 0;
const sounding = new Set(); // live BufferSources
const lit = []; // { id, from, to }: which phrases are sounding when
let levelDb = -100, livePitch = 0;
const live = new Float32Array(4096);
let liveBars = [], livePeak = 0, liveChunks = 0;
let lastItBubble = null;

const STATES = { off: 'Off', listening: 'Listening', hearing: 'Hearing you', thinking: 'Thinking', answering: 'Answering' };
let state = 'off';
function setState(s) {
  state = s;
  $('state').textContent = STATES[s];
  $('state').className = 'state ' + s;
}
const idle = () => setState(started ? 'listening' : 'off');

// ---------- drawing phrases ----------
// Colour is pitch class (C red, around the wheel), darker for low octaves.
function pitchColor(midi) {
  const pc = ((midi % 12) + 12) % 12;
  const light = 34 + Math.max(0, Math.min(1, (midi - 36) / 60)) * 24;
  return `hsl(${Math.round(pc * 30)}, 72%, ${Math.round(light)}%)`;
}
function barEl(b, height) {
  const s = el('span');
  s.style.height = Math.max(3, Math.round(b.a * height)) + 'px';
  if (b.m != null) s.style.background = pitchColor(b.m);
  else if (b.n) s.className = 'noisy';
  return s;
}
function waveEl(bars, height = 40) {
  const w = el('div', 'wave');
  w.style.height = height + 4 + 'px';
  for (const b of bars) w.append(b.gap ? el('span', 'gap') : barEl(b, height));
  return w;
}

// ---------- the conversation ----------
function addTurn({ who, bars, wave, words, note, onClick }) {
  const t = el('div', 'turn ' + who);
  t.append(el('div', 'who', who === 'you' ? 'You' : 'Echolaliator'));
  const b = el(onClick ? 'button' : 'div', 'bubble');
  if (onClick) { b.onclick = onClick; b.title = 'Click to hear it again'; }
  if (bars) wave = waveEl(bars);
  if (wave) b.append(wave);
  const w = el('span', 'words', words ? `“${words}”` : '');
  b.append(w);
  t.noteEl = el('div', 'note', note);
  t.append(b, t.noteEl);
  t.wordsEl = w;
  t.waveEl = wave;
  pushTurn(t);
  if (who === 'it') lastItBubble = b;
  return t;
}
function addSys(text) { pushTurn(el('div', 'sys', text)); }
function pushTurn(node) {
  const talk = $('talk');
  const nearEnd = talk.scrollHeight - talk.scrollTop - talk.clientHeight < 200;
  $('turns').append(node);
  while ($('turns').children.length > 80) $('turns').firstChild.remove();
  if (nearEnd) talk.scrollTop = talk.scrollHeight;
  if (matchMedia('(max-width: 900px)').matches) node.scrollIntoView({ block: 'center' });
}
const ago = (p) => {
  const s = (Date.now() - p.at) / 1000;
  if (s < 50) return 'a moment ago';
  if (s < 90) return 'a minute ago';
  return s < 3600 ? `${Math.round(s / 60)} minutes ago` : 'a while ago';
};
const describe = (p) =>
  [p.duration.toFixed(1) + ' seconds', p.onsets.length + (p.onsets.length === 1 ? ' note' : ' notes'),
    p.startPitch != null ? (noteName(p.startPitch) === noteName(p.endPitch) ? `on ${noteName(p.startPitch)}` : `${noteName(p.startPitch)} to ${noteName(p.endPitch)}`) : 'no clear pitch',
    p.key && `sounds like ${p.key.name}`].filter(Boolean).join(' · ');

// ---------- segmentation: level threshold + silence timeout ----------
class Segmenter {
  constructor(onPhrase) { this.onPhrase = onPhrase; this.reset(); }
  reset() { this.active = false; this.chunks = []; this.pre = []; this.silent = 0; this.len = 0; this.maxDb = -120; }
  feed(chunk, db) {
    const loud = db > S.threshold;
    if (!this.active) {
      if (loud) {
        this.active = true;
        this.chunks = [...this.pre, chunk];
        this.len = this.chunks.reduce((n, c) => n + c.length, 0);
        this.silent = 0;
        this.maxDb = db;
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
    this.maxDb = Math.max(this.maxDb, db);
    if (this.silent / sr >= S.pause || this.len / sr > 30) {
      const keep = Math.max(0, this.len - this.silent + Math.round(0.12 * sr)); // drop the trailing silence
      const all = new Float32Array(this.len);
      let o = 0;
      for (const c of this.chunks) { all.set(c, o); o += c.length; }
      const startWall = this.startWall;
      // too short or too quiet to be worth keeping (a click, a cough, a chair)
      const worth = (this.len - this.silent) / sr >= S.minDur && this.maxDb >= S.threshold + S.minLoud;
      this.reset();
      if (worth) this.onPhrase(all.slice(0, Math.min(all.length, keep)), startWall);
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
  if (!S.headphones && isResponding()) { liveSeg.reset(); liveBars = []; return; } // don't record ourselves
  const ev = liveSeg.feed(chunk, levelDb);
  if (ev === 'start') { setState('hearing'); liveBars = []; livePeak = 0; liveChunks = 0; }
  else if (ev === 'end') { liveBars = []; if (state === 'hearing') idle(); } // too short to keep
  if (liveSeg.active) {
    for (let i = 0; i < chunk.length; i++) livePeak = Math.max(livePeak, Math.abs(chunk[i]));
    if (++liveChunks % 5 === 0) {
      liveBars.push({ a: Math.sqrt(Math.min(1, livePeak * 2.5)), m: livePitch ? hzToMidi(livePitch) : null, n: false });
      if (liveBars.length > 110) liveBars.shift();
      livePeak = 0;
    }
  }
}

// ---------- its memory (the bank) ----------
function addPhrase(samples) {
  const buffer = ctx.createBuffer(1, samples.length, sr);
  buffer.copyToChannel(samples, 0);
  const p = { id: nextId++, at: Date.now(), buffer, text: null, textVec: null, ...analyze(samples, sr) };
  bank.push(p);
  embedSound(p);
  renderBank();
  return p;
}
function removePhrase(p) {
  const i = bank.indexOf(p);
  if (i >= 0) bank.splice(i, 1);
  if (p.turn) p.turn.remove();
  renderBank();
}
function setText(p, text) {
  p.text = text;
  const t = textToVec(text);
  p.textVec = t ? t.vec : null;
  if (p.turn) p.turn.wordsEl.textContent = `“${text}”`;
  embedWords(p);
  renderBank();
}

// ---------- CLAP: sounds and words in one embedding space ----------
// Loaded the first time "By meaning" is chosen. Each phrase gets an embedding
// of its sound (p.emb) and, if it has words, of the words (p.textEmb). A
// spoken or typed request is embedded as text and compared with the sounds.
let clap = null, feelEmb = null, clapStatus = '';
function initClap() {
  if (clap) return;
  clap = createClap((s) => { clapStatus = s; renderModes(); });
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
// Some words match every sound a little, so a phrase is described by the
// words it matches more than the rest of the bank does.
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

// Returns null when it cannot answer; the hand-made word list takes over.
async function clapMeaning(q) {
  if (!clap || !clap.ready) return null;
  const cands = candidates(q, bank, lastReply && lastReply.phrase && lastReply.phrase.id).filter((c) => c.emb);
  if (!cands.length) return null;
  const feel = (p) => feelTags(p).join(' and ');
  if (q.text) {
    const said = contentWords(q.text);
    if (cands.some((c) => c.text && contentWords(c.text).some((w) => said.includes(w)))) return null; // an exact word it has heard: keep that simple rule
    const clean = q.text.replace(NEGATORS_RE, ' ').replace(/\s+/g, ' ').trim();
    const negate = clean !== q.text.trim() && clean.length > 0;
    const got = await within(clap.embedText([clean || q.text]).catch(() => null), 4000);
    if (!got) return null;
    const t = got[0];
    if (!negate) {
      const spoken = cands.filter((c) => c.textEmb).map((c) => ({ c, s: dot(t, c.textEmb) })).sort((a, b) => b.s - a.s)[0];
      if (spoken && spoken.s >= 0.68) return { phrase: spoken.c, why: `“${clean}” means something close to “${spoken.c.text}”, which it heard before.` };
    }
    const p = pickBest(cands, (c) => (negate ? 1 : -1) * dot(t, c.emb), S.variety);
    return { phrase: p, why: `${negate ? 'The sound least like' : 'The sound closest to'} “${clean}”${feel(p) ? `. To it, this one sounds ${feel(p)}.` : '.'}` };
  }
  const e = q.emb || (q.embP && (await within(q.embP, 4000)));
  if (!e) return null;
  const p = pickBest(cands, (c) => -dot(e, c.emb), S.variety);
  return { phrase: p, why: `The phrase that sounds most like yours${feel(p) ? ` (${feel(p)})` : ''}.` };
}

// ---------- hearing a phrase ----------
let lastPhrase = null; // most recent live phrase, for late transcripts and "make a loop"
async function onLivePhrase(samples, startWall) {
  const p = addPhrase(samples);
  p.endWall = performance.now();
  lastPhrase = p;
  p.turn = addTurn({ who: 'you', bars: p.bars, note: describe(p), onClick: () => playPhrase(p, p.turn.waveEl) });
  // Was someone talking during this phrase? Then wait briefly for the words.
  if (speech && speech.lastActivity > startWall - 200) {
    setState('thinking');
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
  if (cmd) { removePhrase(p); idle(); runCommand(cmd, text); return true; }
  setText(p, text);
  return false;
}

// ---------- answering ----------
async function respond(q) {
  const steady = q.onsets.length >= 5 && q.regularity >= S.rhythm;
  if ((S.mode === 'pattern' || (S.autoPattern && steady)) && q.onsets.length >= 3) {
    const why = S.mode === 'pattern' ? 'A beat at your tempo, built from notes it has kept, with your rhythm on top.'
      : 'You played a steady rhythm, so it joined in with a beat at your tempo. (You can turn this off in Settings.)';
    if (startPattern(q, why)) return;
  }
  let r = null;
  if (S.mode === 'meaning' && clap && clap.ready) { setState('thinking'); r = await clapMeaning(q); }
  r = r || choose(S.mode === 'pattern' ? 'duration' : S.mode, q, bank, { variety: S.variety, lastReplyId: lastReply && lastReply.phrase && lastReply.phrase.id });
  if (!r) {
    addSys(bank.length < 2 ? 'Kept. That was the first phrase, so there is nothing to answer with yet. Play another.' : 'Kept. Nothing else to answer with yet.');
    return idle();
  }
  answerWith(r.phrase, r.why);
}
function answerWith(p, why) {
  lastReply = { phrase: p };
  const t = addTurn({ who: 'it', bars: p.bars, words: p.text, note: `${why} You ${p.text ? 'said' : 'played'} it ${ago(p)}.`, onClick: () => playPhrase(p, t.waveEl) });
  playPhrase(p, t.waveEl);
}

function startPattern(source, why) {
  const pattern = buildPattern(source, bank, S.reps);
  if (!pattern) return false;
  stopAll();
  const t0 = ctx.currentTime + 0.08;
  for (const ev of pattern.events) {
    playSlice(ev.phrase.buffer, t0 + ev.t, ev.offset, ev.dur, ev.gain);
    lit.push({ id: ev.phrase.id, from: t0 + ev.t, to: t0 + ev.t + ev.dur });
  }
  markResponding(t0 + pattern.total);
  lastReply = { pattern, source };
  // draw the loop as a grid: one row per layer, one cell per sixteenth note
  const grid = el('div', 'grid');
  const rows = pattern.rows.map((r) => {
    const row = el('div', 'grow' + (r.lastOnly ? ' last-only' : ''));
    row.append(el('span', 'glabel', r.name));
    const cells = [];
    for (let c = 0; c < pattern.cols; c++) {
      const cell = el('div', 'cell' + (c % 4 === 0 ? ' beat' : ''));
      const s = r.cells.get(c);
      if (s) cell.append(barEl({ a: 1, m: s.pitch, n: s.flat > 0.1 }, 16));
      row.append(cell);
      cells.push(cell);
    }
    grid.append(row);
    return { cells, lastOnly: r.lastOnly };
  });
  const t = addTurn({ who: 'it', wave: grid, note: `${why} ${pattern.bpm} beats per minute. The kick is one of the darkest notes it has kept, the snare a noisy one, the hat one of the brightest. `, onClick: () => startPattern(source, 'The same rhythm again, with a new choice of sounds and drum pattern.') });
  const round = el('span', 'round');
  t.noteEl.append(round);
  anim = { grid, rows, round, t0, step: pattern.step, cols: pattern.cols, bars: pattern.bars, to: t0 + pattern.total };
  return true;
}
function playSlice(buffer, when, offset = 0, dur = buffer.duration - offset, gain = 1) {
  const src = ctx.createBufferSource(), g = ctx.createGain();
  src.buffer = buffer;
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(gain, when + 0.004);
  g.gain.setValueAtTime(gain, when + Math.max(0.005, dur - 0.012));
  g.gain.linearRampToValueAtTime(0, when + dur);
  src.connect(g).connect(master);
  src.start(when, offset, dur);
  sounding.add(src);
  src.onended = () => sounding.delete(src);
}
function playPhrase(p, wave) {
  ensureAudio();
  stopAll();
  const when = ctx.currentTime + 0.05;
  if (wave) anim = { wave, from: when, to: when + p.duration };
  playSlice(p.buffer, when);
  lit.push({ id: p.id, from: when, to: when + p.duration });
  markResponding(when + p.duration);
}
function markResponding(until) {
  respondingUntil = until;
  responseWallStart = performance.now();
  setState('answering');
}
function stopAll() {
  for (const s of sounding) { try { s.stop(); } catch {} }
  sounding.clear();
  lit.length = 0;
  respondingUntil = 0;
  clearAnim();
}

// Animation of whatever is sounding: a playhead sweeping across a phrase, or
// the current slice of a loop lighting up.
let anim = null;
function clearAnim() {
  if (!anim) return;
  if (anim.grid) {
    anim.grid.classList.remove('animating', 'final');
    for (const r of anim.rows) for (const c of r.cells) c.classList.remove('now');
    anim.round.textContent = '';
  } else for (const c of anim.wave.children) c.classList.remove('dim');
  anim = null;
}
function drawAnim(now) {
  if (!anim) return;
  if (now >= anim.to) return clearAnim();
  if (anim.grid) {
    const pos = now - anim.t0;
    if (pos < 0) return;
    const stepNo = Math.floor(pos / anim.step), col = stepNo % anim.cols, bar = Math.floor(stepNo / 16);
    anim.grid.classList.add('animating');
    anim.grid.classList.toggle('final', stepNo >= anim.bars * 16 - anim.cols); // the fill only sounds in the last round
    for (const r of anim.rows) r.cells.forEach((c, i) => c.classList.toggle('now', i === col));
    anim.round.textContent = `Bar ${Math.min(anim.bars, bar + 1)} of ${anim.bars}.`;
  } else {
    const kids = anim.wave.children, k = ((now - anim.from) / (anim.to - anim.from)) * kids.length;
    for (let i = 0; i < kids.length; i++) kids[i].classList.toggle('dim', i > k);
  }
}

// ---------- commands (spoken or typed) ----------
function parseCommand(text) {
  const t = text.toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
  const m = t.match(/^(?:mode|switch to|go to|change to)\s+(.+?)(?:\s+mode)?$/) || t.match(/^(.+?)\s+mode$/);
  if (m) {
    const key = Object.keys(ALL_MODES).find((k) => k === m[1] || LABELS[k].toLowerCase() === m[1] || ALL_MODES[k].aliases.includes(m[1]));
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
  addSys(`Command: “${text}”`);
  const musical = () => [...bank].reverse().find((p) => !p.text && p.onsets.length >= 3);
  if (cmd.type === 'mode') setMode(cmd.mode);
  else if (cmd.type === 'stop') { stopAll(); idle(); }
  else if (cmd.type === 'again' && lastReply) lastReply.pattern ? startPattern(lastReply.source, 'The same loop again.') : answerWith(lastReply.phrase, 'Again, as asked.');
  else if (cmd.type === 'loop') { const q = musical(); if (!q || !startPattern(q, 'A loop from the rhythm of your last phrase.')) addSys('Nothing with a rhythm to loop yet.'); }
  else if (cmd.type === 'shuffle' && lastReply && lastReply.pattern) startPattern(lastReply.source, 'Same rhythm, different sounds.');
  else if (cmd.type === 'tempo' && lastReply && lastReply.pattern) {
    startPattern({ ...lastReply.source, period: lastReply.pattern.period * cmd.factor }, cmd.factor < 1 ? 'Faster.' : 'Slower.');
  } else if (cmd.type === 'clear') clearBank();
}
function clearBank() {
  stopAll(); bank.length = 0; lastReply = lastPhrase = null;
  $('turns').replaceChildren();
  renderBank(); idle();
  addSys('Memory emptied.');
}

// Typed text: a command, or words to answer as if they had been spoken.
async function sayTyped(text) {
  if (!text.trim()) return;
  ensureAudio();
  const cmd = parseCommand(text);
  if (cmd) return runCommand(cmd, text);
  addTurn({ who: 'you', words: text, note: 'typed' });
  if (!bank.length) return addSys('Its memory is empty: play something first.');
  const q = { id: -1, text, duration: 1.5, tags: [], vec: { energy: 0.5, speed: 0.5, bright: 0.5, rough: 0.5, height: 0.5, range: 0.5, length: 0.5 } };
  const r = (await clapMeaning(q)) || choose('meaning', q, bank, { variety: S.variety });
  answerWith(r.phrase, r.why);
}

// ---------- saving and loading the memory ----------
function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function exportBank() {
  if (!bank.length) return addSys('Nothing to save yet.');
  const phrases = bank.map((p) => {
    const x = p.buffer.getChannelData(0), pcm = new Int16Array(x.length);
    for (let i = 0; i < x.length; i++) pcm[i] = Math.max(-32767, Math.min(32767, Math.round(x[i] * 32767)));
    return { text: p.text, pcm16: b64(new Uint8Array(pcm.buffer)) };
  });
  const blob = new Blob([JSON.stringify({ format: 'echolaliator-memory', version: 1, sampleRate: sr, phrases })], { type: 'application/json' });
  const a = el('a');
  a.href = URL.createObjectURL(blob);
  a.download = `echolaliator-memory-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  addSys(`Saved ${bank.length} phrases to a file.`);
}
async function resample(samples, from) {
  if (from === sr) return samples;
  const off = new OfflineAudioContext(1, Math.ceil((samples.length * sr) / from), sr);
  const buf = off.createBuffer(1, samples.length, from);
  buf.copyToChannel(samples, 0);
  const src = off.createBufferSource();
  src.buffer = buf; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0).slice();
}
async function importBank(file) {
  ensureAudio();
  try {
    const d = JSON.parse(await file.text());
    if (d.format !== 'echolaliator-memory' || !Array.isArray(d.phrases)) throw new Error('not a memory file');
    for (const ph of d.phrases) {
      const bin = atob(ph.pcm16), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const pcm = new Int16Array(bytes.buffer), x = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) x[i] = pcm[i] / 32767;
      const p = addPhrase(await resample(x, d.sampleRate));
      if (ph.text) setText(p, ph.text);
    }
    addSys(`Loaded ${d.phrases.length} phrases from ${file.name}.`);
  } catch (e) {
    addSys(`Could not load ${file.name}: ${e.message}.`);
  }
}
async function addFiles(files) {
  ensureAudio();
  for (const f of files) {
    try {
      const buf = await ctx.decodeAudioData(await f.arrayBuffer());
      const x = buf.getChannelData(0);
      const before = bank.length;
      const seg = new Segmenter((samples) => addPhrase(samples));
      for (let i = 0; i + 512 <= x.length; i += 512) { const c = x.slice(i, i + 512); seg.feed(c, rmsDb(c)); }
      for (let i = 0; i < (S.pause * sr) / 512 + 2; i++) seg.feed(new Float32Array(512), -120); // flush the last phrase
      addSys(`${f.name}: found ${bank.length - before} phrase(s).`);
    } catch { addSys(`Could not read ${f.name}.`); }
  }
}

// ---------- audio setup ----------
// iOS decides where sound goes (loudspeaker, earpiece, or nowhere when the
// ring switch is on silent) from the page's audio session, and with the
// microphone open it tends to pick the earpiece. Browser video calls do come
// out of the loudspeaker, so on iOS we copy what they do: echo cancellation
// on, playback through an <audio> element, session type left on automatic.
// Each choice can be overridden in the URL to try others on a real phone:
//   ?ec=0|1  ?out=el|ctx  ?session=auto|par  ?duplex=half
// duplex=half releases the microphone while it answers, so iOS has no reason
// to use the earpiece at all (it cannot hear you until it has finished).
const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const Q = new URLSearchParams(location.search);
const AUDIO = {
  ec: (Q.get('ec') ?? (IOS ? '1' : '0')) === '1',
  el: (Q.get('out') ?? (IOS ? 'el' : 'ctx')) === 'el',
  session: Q.get('session') === 'par' ? 'play-and-record' : 'auto',
  half: Q.get('duplex') === 'half',
};
let outEl = null;
function setAudioSession(type) {
  try { if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type; } catch {}
}
function ensureAudio() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    sr = ctx.sampleRate;
    master = ctx.createGain();
    if (AUDIO.el) {
      const out = ctx.createMediaStreamDestination();
      master.connect(out);
      outEl = new Audio();
      outEl.srcObject = out.stream;
      outEl.playsInline = true;
    } else master.connect(ctx.destination);
    // iOS interrupts the context when the audio session changes (microphone
    // opening, a call, switching apps); pick it back up on the next touch.
    const wake = () => {
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
      if (outEl && outEl.paused) outEl.play().catch(() => {});
    };
    document.addEventListener('pointerdown', wake, true);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  }
  if (!micStream && !micBusy) setAudioSession('playback');
  ctx.resume().catch(() => {});
  if (outEl && outEl.paused) {
    outEl.play().catch(() => { // the element would not play: fall back to the direct output
      if (outEl) { outEl = null; master.disconnect(); master.connect(ctx.destination); }
    });
  }
}
let micStream = null, micNode = null, micBusy = false;
async function openMic() {
  micBusy = true;
  try {
    setAudioSession(AUDIO.session);
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: AUDIO.ec, noiseSuppression: false, autoGainControl: false } });
    if (!micNode) {
      await ctx.audioWorklet.addModule('capture-worklet.js');
      micNode = new AudioWorkletNode(ctx, 'capture');
      const mute = ctx.createGain();
      mute.gain.value = 0;
      micNode.connect(mute).connect(ctx.destination); // keeps the worklet running; silent
      micNode.port.onmessage = (e) => started && onMicChunk(e.data);
    }
    stream.source = ctx.createMediaStreamSource(stream);
    stream.source.connect(micNode);
    micStream = stream;
    if (ctx.state !== 'running') await ctx.resume().catch(() => {}); // opening the microphone can interrupt it on iOS
  } finally { micBusy = false; }
}
function closeMic() {
  if (micStream) { micStream.source.disconnect(); micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
  liveSeg.reset(); liveBars = []; levelDb = -100;
  setAudioSession('playback');
}
// Half duplex: the microphone is open only while nothing is sounding.
function syncMic() {
  if (!AUDIO.half || !started || micBusy) return;
  if (respondingUntil > 0 && isResponding()) { if (micStream) closeMic(); }
  else if (!micStream) openMic().catch((err) => { addSys('Could not reopen the microphone: ' + err.message); stopListening(); });
}
async function start() {
  if (started) return stopListening();
  if (micBusy) return;
  ensureAudio();
  try { await openMic(); } catch (err) {
    setAudioSession('playback');
    addSys('Could not open the microphone: ' + err.message);
    return;
  }
  started = true;
  $('start').textContent = 'Stop listening';
  $('start').classList.remove('primary');
  if (!$('turns').children.length) addSys('Listening. Play or sing a short phrase, then pause.');
  idle();
  if (!speech && !AUDIO.half) { // the recogniser holds the microphone too, which would defeat half duplex
    speech = createSpeech({
      onInterim: (t) => { if (t) $('liveNote').textContent = `“${t}”`; },
      onFinal: onStrayFinal,
      onStatus: (s) => { $('speechstatus').textContent = s === 'listening for speech' ? '' : 'Voice commands are unavailable: ' + s + '.'; },
    });
  }
}
function stopListening() {
  started = false;
  stopAll();
  closeMic();
  $('start').textContent = 'Start listening';
  $('start').classList.add('primary');
  idle();
}

// ---------- UI ----------
function setMode(mode) {
  S.mode = mode; save();
  if (mode === 'meaning') initClap();
  renderModes();
}
function renderModes() {
  const loading = clap && !clap.ready && !clap.failed;
  $('modes').replaceChildren(...ORDER.map((key) => {
    const b = el('button', key === S.mode ? 'on' : '', LABELS[key]);
    if (key === 'meaning' && loading) b.prepend(el('span', 'spinner'));
    b.title = ALL_MODES[key].hint;
    b.onclick = () => setMode(key);
    return b;
  }));
  let hint = ALL_MODES[S.mode].hint;
  if (S.mode === 'meaning') {
    if (loading) hint = `Getting the model that connects words and sounds (about 160 MB, only the first time): ${clapStatus}. Until then it uses a small built-in word list.`;
    else if (clap && clap.failed) hint = 'The words-and-sounds model could not be loaded, so it is using a small built-in word list. ' + hint;
    else hint = 'Say or type something like “something calm” or “not noisy” and it finds the sound that fits. If you play instead, it answers with the phrase that sounds most alike.';
  }
  $('hint').textContent = hint;
}
function buildSettings() {
  $('settings').replaceChildren();
  for (const s of SETTINGS) {
    if (s.check) {
      const l = el('label', 'check'), i = el('input');
      i.type = 'checkbox'; i.checked = S[s.key];
      i.onchange = () => { S[s.key] = i.checked; save(); if (s.key === 'headphones') $('introHeadphones').checked = i.checked; };
      if (s.key === 'headphones') i.id = 'setHeadphones';
      l.append(i, ' ' + s.label);
      $('settings').append(l);
    } else {
      const l = el('label', '', s.label), i = el('input'), o = el('output');
      Object.assign(i, { type: 'range', min: s.min, max: s.max, step: s.step, value: S[s.key] });
      i.setAttribute('aria-label', s.label);
      const show = () => { o.textContent = S[s.key] + s.unit; };
      i.oninput = () => { S[s.key] = +i.value; save(); show(); };
      show();
      $('settings').append(l, i, o);
    }
  }
  $('introHeadphones').checked = S.headphones;
  $('threshold').value = S.threshold;
}
function buildUI() {
  renderModes();
  if (S.mode === 'meaning') initClap();
  buildSettings();
  $('resetBtn').onclick = () => { Object.assign(S, DEFAULTS, { mode: S.mode, showHow: S.showHow, showCheat: S.showCheat }); save(); buildSettings(); };
  const closeIntro = () => { $('intro').hidden = true; };
  $('start2').onclick = () => { closeIntro(); start(); };
  $('skipIntro').onclick = closeIntro;
  $('start2').focus();
  $('introHeadphones').onchange = (e) => { S.headphones = e.target.checked; save(); $('setHeadphones').checked = S.headphones; };
  $('threshold').oninput = (e) => { S.threshold = +e.target.value; save(); };
  $('start').onclick = start;

  const showHow = (v) => { S.showHow = v; save(); $('how').hidden = !v; };
  const showCheat = (v) => { S.showCheat = v; save(); $('cheat').hidden = !v; $('cheatBtn').classList.toggle('on', v); };
  showHow(S.showHow); showCheat(S.showCheat);
  $('hideHow').onclick = () => showHow(false);
  const howModal = (open) => { $('howModal').hidden = !open; if (open) $('closeHow').focus(); else $('howBtn').focus(); };
  $('howBtn').onclick = () => howModal(true);
  $('closeHow').onclick = () => howModal(false);
  $('howModal').onclick = (e) => { if (e.target === $('howModal')) howModal(false); };
  $('howModal').onkeydown = (e) => { if (e.key === 'Escape') howModal(false); };
  $('hideCheat').onclick = () => showCheat(false);
  $('cheatBtn').onclick = () => { showCheat(!S.showCheat); if (S.showCheat) $('cheat').scrollIntoView({ block: 'nearest' }); };

  const drawer = (open) => { $('drawer').hidden = !open; if (open) $('closeDrawer').focus(); else $('moreBtn').focus(); };
  $('moreBtn').onclick = () => drawer($('drawer').hidden);
  $('closeDrawer').onclick = () => drawer(false);
  $('drawer').onkeydown = (e) => { if (e.key === 'Escape') drawer(false); };

  $('files').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
  $('importFile').onchange = (e) => { if (e.target.files[0]) importBank(e.target.files[0]); e.target.value = ''; };
  $('exportBtn').onclick = exportBank;
  $('clearBtn').onclick = () => { if (confirm('Forget every phrase it has kept?')) clearBank(); };
  $('sayform').onsubmit = (e) => { e.preventDefault(); sayTyped($('say').value); $('say').value = ''; };

  $('key').replaceChildren(...NOTE_NAMES.map((n, i) => { const s = el('span', '', n); s.style.background = pitchColor(60 + i); return s; }));
}

function renderBank() {
  $('count').textContent = bank.length ? `· ${bank.length} phrase${bank.length === 1 ? '' : 's'}` : '';
  $('mapEmpty').hidden = bank.length > 0;
  // the map: x is length, y is pitch
  for (const d of [...$('map').querySelectorAll('.dot')]) d.remove();
  for (const p of bank) {
    const d = el('button', 'dot');
    const x = Math.max(0, Math.min(1, (Math.log2(p.duration) - Math.log2(0.2)) / (Math.log2(12) - Math.log2(0.2))));
    const jitter = ((p.id * 37) % 11) / 11;
    const y = p.medPitch != null ? 0.72 - Math.max(0, Math.min(1, (p.medPitch - 36) / 60)) * 0.64 : 0.84 + jitter * 0.1;
    d.style.left = 5 + x * 90 + '%';
    d.style.top = y * 100 + '%';
    if (p.medPitch != null) d.style.background = pitchColor(p.medPitch);
    else if (p.vec.rough > 0.6) d.classList.add('noisy');
    if (p.text) d.classList.add('said');
    d.dataset.id = p.id;
    d.title = (p.text ? `“${p.text}” · ` : '') + describe(p);
    d.setAttribute('aria-label', 'Play phrase: ' + d.title);
    d.onclick = () => playPhrase(p);
    $('map').append(d);
  }
  // the full list, in the drawer
  $('bank').replaceChildren(...[...bank].reverse().map((p) => {
    const c = el('div', 'card'), play = el('button', 'play'), del = el('button', 'del', 'Remove');
    const tags = [...feelTags(p), ...p.tags].join(', ');
    play.append(waveEl(p.bars, 26), el('span', 'facts', (p.text ? `“${p.text}” · ` : '') + describe(p) + (tags ? ' · ' + tags : '')));
    play.onclick = () => playPhrase(p);
    del.onclick = () => removePhrase(p);
    c.append(play, del);
    return c;
  }));
}

// ---------- the animation loop: meter, live waveform, highlights ----------
let tick = 0, liveDrawn = 0;
function frame() {
  requestAnimationFrame(frame);
  const now = ctx ? ctx.currentTime : 0;
  if (ctx && tick++ % 3 === 0) livePitch = started && levelDb > S.threshold ? detectPitch(live, sr) : 0;

  const lvl = Math.max(0, Math.min(1, (levelDb + 70) / 60));
  $('level').style.width = lvl * 100 + '%';
  $('level').classList.toggle('loud', levelDb > S.threshold);

  // the phrase being played right now
  const showLive = liveSeg.active && liveBars.length > 0;
  if ($('live').hidden === showLive) {
    $('live').hidden = !showLive;
    if (showLive) { $('liveNote').textContent = 'hearing you…'; $('talk').scrollTop = $('talk').scrollHeight; }
  }
  if (showLive) {
    const w = $('liveWave');
    if (liveDrawn > liveBars.length || liveBars.length >= 110) { w.replaceChildren(); liveDrawn = 0; }
    for (; liveDrawn < liveBars.length; liveDrawn++) w.append(barEl(liveBars[liveDrawn], 40));
  } else liveDrawn = 0, $('liveWave').replaceChildren();

  const playing = new Set(lit.filter((l) => now >= l.from && now < l.to).map((l) => String(l.id)));
  for (const d of $('map').querySelectorAll('.dot')) {
    d.classList.toggle('playing', playing.has(d.dataset.id));
    d.classList.toggle('yours', lastPhrase != null && d.dataset.id === String(lastPhrase.id));
  }
  if (lastItBubble) lastItBubble.classList.toggle('playing', isResponding() && state === 'answering');
  drawAnim(now);
  if (ctx && state === 'answering' && !isResponding()) idle();
  syncMic();
}

buildUI();
renderBank();
frame();
window.echolaliator = { bank, S, sayTyped, parseCommand, get clap() { return clap; } }; // for poking at from the console
