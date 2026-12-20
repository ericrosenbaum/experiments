// Echolaliator, chat version: you make a sound, it makes a sound.
// Each sound is described as an envelope shape and a sequence of syllables
// (tones, noises, silences: see syllables.js). The answer is a playful
// reworking of it, about as long as it was (see moves.js), and under each
// answer it says what it did. Words are recognised in the background
// (words.js) and used in later answers.
import { detectPitch, hzToMidi } from '../analysis.js';
import { createAudioIO } from '../shared/audio-io.js';
import { Segmenter, rmsDb } from '../shared/segmenter.js';
import { makePhrase, pitchColor } from '../shared/phrase.js';
import { Pulse, rises, findLag } from './pulse.js';
import { syllabify, isSound, sequenceText } from './syllables.js';
import { makeMoves, newState } from './moves.js';
import { makeSpeaker, asText } from './sentences.js';
import { render, planBars } from './render.js';
import { createWords } from './words.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

const DEFAULTS = { threshold: -40, pause: 0.3, headphones: false, lock: true, words: true };
const STORE = 'echolaliator-chat-v2';
const S = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(STORE) || '{}'));
const save = () => localStorage.setItem(STORE, JSON.stringify(S));

// ---------- state ----------
const bank = [];
const pulse = new Pulse();
let seg = null, started = false;
// the words its sentences are made from: fetched once, and until they arrive it answers without them
let speaker = null;
fetch(new URL('./lexicon-en.json', import.meta.url)).then((r) => r.json()).then((lex) => { speaker = makeSpeaker(lex); }).catch(() => {});
const moves = makeMoves(Math.random, () => speaker), memory = newState();
let speakFrom = 0, speakUntil = 0; // audio-clock times of the answer now playing
let roundTrip = 0.08, measured = false;
const lags = [];
let calib = null;
let levelDb = -100, livePitch = 0;
const live = new Float32Array(4096);
let liveBars = [], livePeak = 0, liveChunks = 0;
let anim = null, state = 'off';

const io = createAudioIO({ onChunk });

const STATES = { off: 'Off', listening: 'Listening', hearing: 'Hearing you', answering: 'Answering' };
function setState(s) {
  state = s;
  $('state').textContent = STATES[s];
  $('state').className = 'state ' + s;
}
const idle = () => setState(started ? 'listening' : 'off');

// ---------- hearing ----------
// A chunk stamped t holds sound that was in the air about `roundTrip` before
// t on the scheduling clock, so its own answer shows up in the microphone
// from speakFrom + roundTrip to speakUntil + roundTrip.
const hearingItself = (t) => !S.headphones && t > speakFrom + roundTrip - 0.06 && t < speakUntil + roundTrip + 0.12;

function onChunk(chunk, t) {
  levelDb = rmsDb(chunk);
  live.copyWithin(0, chunk.length);
  live.set(chunk, live.length - chunk.length);
  if (calib) calibFeed(chunk, t);
  if (hearingItself(t)) { seg.reset(); liveBars = []; return; }
  const ev = seg.feed(chunk, levelDb, t);
  if (ev === 'start') { setState('hearing'); liveBars = []; livePeak = 0; liveChunks = 0; }
  else if (ev === 'end') { liveBars = []; if (state === 'hearing') idle(); }
  if (seg.active) {
    for (let i = 0; i < chunk.length; i++) livePeak = Math.max(livePeak, Math.abs(chunk[i]));
    if (++liveChunks % 5 === 0) {
      liveBars.push({ a: Math.sqrt(Math.min(1, livePeak * 2.5)), m: livePitch ? hzToMidi(livePitch) : null });
      if (liveBars.length > 110) liveBars.shift();
      livePeak = 0;
    }
  }
}
// With a beat found, wait most of a beat before deciding you have finished,
// so a rhythm with rests in it is not answered half way through.
const segConfig = () => ({
  threshold: S.threshold, minDur: 0.05, minLoud: 6,
  pause: S.lock && pulse.grid ? Math.max(S.pause, pulse.grid.beat * 0.9) : S.pause,
});

// ---------- a sound arrives ----------
const SHAPES = { blip: 'A blip', struck: 'Struck, then dying away', swelling: 'Swelling', steady: 'Steady', arched: 'Rising and falling', rippling: 'Rippling', bursts: 'In bursts' };

function onPhrase(samples, meta) {
  const ctx = io.ctx;
  const p = makePhrase(samples, io.sr, ctx);
  p.samples = samples; p.sr = io.sr;
  const d = syllabify(samples, io.sr, p, p.notes);
  for (const s of d.syllables) s.phrase = p;
  p.syl = d.syllables; p.sounds = p.syl.filter(isSound); p.shape = d.shape; p.env = d.env;
  p.level = Math.max(1e-4, ...p.sounds.map((s) => s.peak));
  p.words = [];
  bank.push(p);
  if (bank.length > 60) bank.shift();
  $('hero').hidden = true;
  p.turn = addTurn({ who: 'you', label: SHAPES[p.shape], bars: p.bars, note: sequenceText(p.syl), replay: () => speak(p.whole || (p.whole = answer(moves.echo(p))), null, true) });

  if (S.lock) {
    const ev = pulse.add(p.cuts.map((c) => meta.t0 + c.t + c.attack - roundTrip), ctx.currentTime);
    if (ev === 'locked') addSys(`Found your beat: ${Math.round(60 / pulse.grid.beat)} a minute. Its answers now start on it.`);
    else if (ev === 'lost') addSys('Lost the beat. Answering straight away again.');
  }
  const plan = answer(moves.choose(p, bank, memory));
  plan.length = p.duration;
  speak(plan, meta);
  listenForWords(p); // after the answer is on its way
}

// A plan from moves.js, made into sound.
function answer(plan) {
  const out = render(plan.events, plan.total, io.sr);
  plan.buffer = io.ctx.createBuffer(1, out.length, io.sr);
  plan.buffer.copyToChannel(out, 0);
  plan.out = out;
  plan.bars = planBars(plan.events, plan.total, out, io.sr);
  return plan;
}

// ---------- words, in the background ----------
const words = createWords((s) => { $('model').textContent = s; });
async function listenForWords(p) {
  if (!S.words || p.duration < 0.35 || !p.sounds.some((s) => s.cls === 'tone')) return;
  const found = await words.transcribe(p.samples, io.sr);
  if (!found.length || !bank.includes(p)) return;
  // the recogniser's times run on through silences: keep each word to where there is sound
  for (const w of found) {
    for (const s of p.syl) {
      if (isSound(s)) continue;
      if (s.t <= w.t && s.t + s.dur > w.t) { const d = Math.min(w.dur - 0.06, s.t + s.dur - w.t); w.t += d; w.dur -= d; }
      else if (s.t > w.t + 0.08 && s.t < w.t + w.dur) w.dur = s.t - w.t;
    }
  }
  p.words = found.filter((w) => w.dur >= 0.05).map((w, index) => ({ ...w, index, phrase: p }));
  if (p.turn.isConnected) p.turn.append(el('p', 'said', `“${found.map((w) => w.text).join(' ')}”`));
}

// ---------- speaking ----------
function speak(plan, meta, again) {
  const ctx = io.ensure();
  io.stopAll();
  let start = ctx.currentTime + 0.03, onBeat = false;
  if (!again && S.lock && pulse.grid) { start = pulse.nextBeat(start + 0.004) - 0.004; onBeat = true; }
  io.play({ buffer: plan.buffer, when: start, dur: plan.total });
  speakFrom = start; speakUntil = start + plan.total;
  setState('answering');
  if (again) { if (plan.turn) anim = { wave: plan.turn.waveEl, from: start, to: speakUntil }; return; }
  // from the end of your sound to the start of its answer, as heard in the room
  const gap = start - meta.tEnd + roundTrip;
  const t = addTurn({ who: 'it', label: plan.label, bars: plan.bars, note: plan.why, text: plan.text, said: plan.said,
    meta: `${gap.toFixed(2)} s after you${onBeat ? ', on the beat' : ''} · ${plan.total.toFixed(1)} s for your ${plan.length.toFixed(1)} s`, replay: () => speak(plan, null, true) });
  plan.turn = t;
  anim = { wave: t.waveEl, from: start, to: speakUntil };
  // listen for its own answer coming back, to learn the round trip
  if (!S.headphones && plan.total > 0.08) calib = { start, until: speakUntil + 0.6, chunks: [], t0: null, ref: plan.out.subarray(0, Math.floor(Math.min(plan.total, 3) * io.sr)) };
  else calib = null;
}

// ---------- measuring the round trip ----------
function calibFeed(chunk, t) {
  const c = calib;
  if (t < c.start - 0.05) return;
  if (c.t0 == null) c.t0 = t;
  c.chunks.push(chunk);
  if (t < c.until) return;
  calib = null;
  const hop = Math.round(io.sr * 0.002), mic = new Float32Array(c.chunks.length * chunk.length);
  c.chunks.forEach((x, i) => mic.set(x, i * chunk.length));
  const f = findLag(rises(c.ref, hop), rises(mic, hop), Math.round(((c.start - c.t0) * io.sr) / hop), 250);
  if (f.score < 0.4) return; // could not hear itself (headphones, or echo cancelling)
  lags.push((f.lag * hop) / io.sr);
  if (lags.length > 5) lags.shift();
  roundTrip = median(lags);
  measured = true;
  showTrip();
}
const showTrip = () => { $('trip').textContent = `${Math.round(roundTrip * 1000)} ms ${measured ? '(measured by hearing itself)' : '(a guess, until it hears itself answer)'}`; };

// ---------- the conversation on screen ----------
function barEl(b, height) {
  const s = el('span');
  if (b.gap) { s.className = 'gap'; return s; }
  s.style.height = Math.max(3, Math.round(b.a * height)) + 'px';
  if (b.m != null) s.style.background = pitchColor(b.m);
  else if (b.n) s.className = 'noisy';
  return s;
}
function addTurn({ who, label, bars, note, meta, replay, text, said }) {
  const t = el('div', 'turn ' + who);
  const b = el('button', 'bubble');
  b.setAttribute('aria-label', (who === 'you' ? 'Your sound' : 'Its answer') + ': play again');
  b.onclick = replay;
  const w = el('div', 'wave');
  for (const x of bars) w.append(barEl(x, 40));
  b.append(w);
  t.waveEl = w;
  const n = el('p', 'note');
  if (label) n.append(el('b', '', label + '. '));
  n.append(note);
  t.append(b);
  if (text) t.append(el('p', 'said', `“${text}”`));
  if (said) {
    // the words it had recordings of are marked; the rest it made up
    const line = el('p', 'said', '“');
    asText(said.map((x) => ({ w: x.text, after: x.after }))).split(' ').forEach((w, i) => line.append(i ? ' ' : '', said[i].own ? el('b', '', w) : w));
    line.append('”');
    t.append(line);
  }
  t.append(n);
  if (meta) t.append(el('p', 'meta', meta));
  push(t);
  return t;
}
const addSys = (text) => push(el('p', 'sys', text));
function push(node) {
  $('turns').append(node);
  while ($('turns').children.length > 60) $('turns').firstChild.remove();
  $('talk').scrollTop = $('talk').scrollHeight;
}

// ---------- start, stop, settings ----------
async function toggle() {
  if (started) {
    started = false;
    io.stopAll(); io.closeMic(); speakUntil = 0;
    if (seg) seg.reset();
    liveBars = []; levelDb = -100;
  } else {
    io.ensure();
    try { await io.openMic(); } catch (err) { $('hero').hidden = true; addSys('Could not open the microphone: ' + err.message); return; }
    if (!seg) seg = new Segmenter(io.sr, segConfig, onPhrase);
    if (!measured) roundTrip = io.roundTripGuess();
    if (S.words) words.start();
    showTrip();
    started = true;
  }
  $('mic').classList.toggle('on', started);
  $('mic').setAttribute('aria-pressed', started);
  $('micLabel').textContent = started ? 'Stop' : 'Start';
  $('heroStart').textContent = bank.length ? 'Start listening' : 'Start';
  $('hero').hidden = started || bank.length > 0;
  idle();
}
function clearAll() {
  io.stopAll(); bank.length = 0; Object.assign(memory, newState()); pulse.reset();
  $('turns').replaceChildren();
  $('hero').hidden = started;
  if (started) addSys('Memory emptied. Make a sound.');
}
function buildUI() {
  $('mic').onclick = toggle;
  $('heroStart').onclick = toggle;
  $('threshold').value = S.threshold;
  $('threshold').oninput = (e) => { S.threshold = +e.target.value; save(); };
  const sheet = (open) => { $('sheet').hidden = !open; (open ? $('closeSheet') : $('menu')).focus(); };
  $('menu').onclick = () => sheet($('sheet').hidden);
  $('closeSheet').onclick = () => sheet(false);
  $('sheet').onkeydown = (e) => { if (e.key === 'Escape') sheet(false); };
  $('scrim').onclick = () => sheet(false);
  const pause = $('pause'), show = () => { $('pauseOut').textContent = S.pause.toFixed(2) + ' s'; };
  pause.value = S.pause; show();
  pause.oninput = () => { S.pause = +pause.value; save(); show(); };
  for (const key of ['headphones', 'lock', 'words']) {
    $(key).checked = S[key];
    $(key).onchange = (e) => { S[key] = e.target.checked; save(); if (key === 'lock' && !S.lock) pulse.reset(); if (key === 'words' && S.words && started) words.start(); };
  }
  $('clear').onclick = () => { if (confirm('Forget every sound it has kept?')) { clearAll(); sheet(false); } };
}

// ---------- every frame: meter, the sound being made, playheads, the beat ----------
let tick = 0, liveDrawn = 0;
function frame() {
  requestAnimationFrame(frame);
  const now = io.ctx ? io.ctx.currentTime : 0;
  if (io.ctx && tick++ % 3 === 0) livePitch = started && levelDb > S.threshold ? detectPitch(live, io.sr) : 0;
  $('level').style.width = Math.max(0, Math.min(1, (levelDb + 70) / 60)) * 100 + '%';
  $('level').classList.toggle('loud', levelDb > S.threshold);

  const showLive = !!seg && seg.active && liveBars.length > 0;
  if ($('live').hidden === showLive) { $('live').hidden = !showLive; if (showLive) $('talk').scrollTop = $('talk').scrollHeight; }
  if (showLive) {
    const w = $('liveWave');
    if (liveDrawn > liveBars.length || liveBars.length >= 110) { w.replaceChildren(); liveDrawn = 0; }
    for (; liveDrawn < liveBars.length; liveDrawn++) w.append(barEl(liveBars[liveDrawn], 40));
  } else if (liveDrawn) { liveDrawn = 0; $('liveWave').replaceChildren(); }

  if (anim) {
    const kids = anim.wave.children, k = ((now - anim.from) / (anim.to - anim.from)) * kids.length;
    const done = now >= anim.to;
    for (let i = 0; i < kids.length; i++) kids[i].classList.toggle('dim', !done && i > k);
    if (done) anim = null;
  }
  if (state === 'answering' && now > speakUntil) idle();

  if (pulse.expire(now)) addSys('No beat for a while. Answering straight away again.');
  const g = S.lock && pulse.grid;
  $('beat').hidden = !g;
  if (g) {
    const ph = (((now - g.phase) / g.beat) % 1 + 1) % 1;
    $('beatDot').classList.toggle('on', ph < 0.18);
    $('beatText').textContent = Math.round(60 / g.beat);
  }
}

buildUI();
frame();
window.chat = { bank, S, pulse, io, moves, memory, words, onPhrase, get roundTrip() { return roundTrip; } }; // for poking at from the console
