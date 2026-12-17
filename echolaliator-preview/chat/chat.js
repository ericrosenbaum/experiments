// Echolaliator, chat version: you make a sound, it makes a sound.
// It decides for itself how to answer (see `choose`), says why in a line
// under each answer, and tries to find a beat you both can land on.
import { noteName, detectPitch, hzToMidi } from '../analysis.js';
import { createAudioIO } from '../shared/audio-io.js';
import { Segmenter, rmsDb } from '../shared/segmenter.js';
import { makePhrase, pitchColor } from '../shared/phrase.js';
import { Pulse, rises, findLag } from './pulse.js';
import { createClap, dot } from '../clap.js';
import { FEEL_WORDS } from '../lexicon.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const any = (a) => a[Math.floor(Math.random() * a.length)];
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

const DEFAULTS = { threshold: -40, pause: 0.3, headphones: false, lock: true };
const STORE = 'echolaliator-chat-v1';
const S = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(STORE) || '{}'));
const save = () => localStorage.setItem(STORE, JSON.stringify(S));

// ---------- state ----------
const bank = [];
const pulse = new Pulse();
let seg = null, started = false;
let lastReply = null, prevHeard = null, streak = 0;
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

function kindOf(p) {
  const n = p.cuts.length;
  if (p.tune) return 'tune';
  if (n >= 3) return 'rhythm';
  if (p.duration < 0.5 && !(p.voiced > 0.5 && p.duration > 0.35)) return 'hit';
  if (p.medPitch != null && p.voiced > 0.45) return 'note';
  return p.duration > 2.5 ? 'long' : 'sound';
}
const heard = (p) => ({
  hit: 'a short hit',
  rhythm: `a rhythm, ${p.cuts.length} hits`,
  tune: p.tune && `a tune: ${p.tune.slice(0, 6).map((n) => noteName(n.midi)).join(' ')}${p.tune.length > 6 ? ' …' : ''}`,
  note: `a note, ${noteName(p.medPitch)}`,
  long: `a long sound, ${p.duration.toFixed(1)} s`,
  sound: `a sound, ${p.duration.toFixed(1)} s`,
}[p.kind]);

async function onPhrase(samples, meta) {
  const ctx = io.ctx;
  const p = makePhrase(samples, io.sr, ctx);
  p.kind = kindOf(p);
  bank.push(p);
  if (bank.length > 60) bank.shift();
  embed(p);
  $('hero').hidden = true;
  addTurn({ who: 'you', bars: p.bars, note: 'Heard ' + heard(p) + '.', replay: () => speak(whole(p), null, true) });

  // does it repeat what you did last time?
  streak = prevHeard && prevHeard.kind === p.kind && dist(prevHeard.vec, p.vec) < 0.14 && durDist(prevHeard, p) < 0.4 ? streak + 1 : 0;
  prevHeard = p;

  if (S.lock) {
    const ev = pulse.add(p.cuts.map((c) => meta.t0 + c.t + c.attack - roundTrip), ctx.currentTime);
    if (ev === 'locked') addSys(`Found your beat: ${Math.round(60 / pulse.grid.beat)} a minute. Its answers now land on it.`);
    else if (ev === 'lost') addSys('Lost the beat. Answering straight away again.');
  }
  const plan = await choose(p);
  speak(plan, meta);
}

// ---------- answering: the moves ----------
// Each move returns a plan: { label, why, events, total, anchor } where
// events are pieces of kept sounds ({ phrase, at, offset, dur, gain, rate })
// and anchor is when the first attack falls, which is what lands on the beat.
const AXES = ['energy', 'speed', 'bright', 'rough', 'height', 'range', 'length'];
function dist(a, b, skip) {
  let s = 0, n = 0;
  for (const k of AXES) if (k !== skip) { s += (a[k] - b[k]) ** 2; n++; }
  return Math.sqrt(s / n);
}
const durDist = (a, b) => Math.abs(Math.log2(a.duration / b.duration));
const others = (q) => bank.filter((p) => p !== q);
const fresh = (c) => (c.length > 2 && lastReply ? c.filter((p) => p !== lastReply) : c); // not the same answer twice running
function pick(cands, score, variety = 2) {
  const ranked = [...cands].sort((a, b) => score(a) - score(b));
  return any(ranked.slice(0, Math.max(1, Math.min(variety, Math.ceil(cands.length / 3)))));
}
const whole = (p, label, why) => ({ label, why, main: p, total: p.duration, anchor: p.first, events: [{ phrase: p, at: 0, offset: 0, dur: p.duration, gain: 1, rate: 1 }] });
const feelOf = (p) => p.tags.slice(0, 3).join(', ') || 'plain';
const steps = (n) => `${n} semitone${n === 1 ? '' : 's'}`;

const MOVES = {
  echo: (q) => whole(q, 'Echo', 'Your first sound. It has nothing else to say yet, so it copies you.'),
  swap: (q) => whole(others(q)[0], 'The other one', 'It knows two sounds now. You made one, so here is the other.'),

  hit(q) {
    const short = fresh(others(q).filter((p) => p.duration < 0.7));
    if (short.length) return whole(pick(short, (c) => durDist(q, c)), 'Hit for hit', 'A short sound gets a short one back.');
    const pool = others(q).flatMap((p) => p.cuts);
    if (!pool.length) return null;
    const c = pick(pool, (x) => -x.peak, 3), dur = Math.min(c.dur, 0.45);
    return { label: 'Hit for hit', why: 'A short sound gets a short one back: one note cut out of something longer.', main: c.phrase, total: dur, anchor: c.attack,
      events: [{ phrase: c.phrase, at: 0, offset: c.t, dur, gain: 1, rate: 1 }] };
  },

  rhythm(q) {
    const hits = q.cuts;
    const pool = others(q).flatMap((p) => p.cuts);
    if (hits.length < 3 || !pool.length) return null;
    // up to three sounds, dark to bright, cast onto your darker and brighter hits
    const cast = pool.sort(() => Math.random() - 0.5).slice(0, 3).sort((a, b) => a.centroid - b.centroid);
    const order = [...hits].sort((a, b) => a.centroid - b.centroid), top = Math.max(...hits.map((h) => h.peak));
    const t0 = hits[0].t + hits[0].attack, seen = new Set(), events = [];
    for (const h of hits) {
      let at = h.t + h.attack - t0;
      if (S.lock && pulse.grid) at = pulse.snap(at);
      if (seen.has(at.toFixed(3))) continue;
      seen.add(at.toFixed(3));
      const c = cast[Math.min(cast.length - 1, Math.floor((order.indexOf(h) / hits.length) * cast.length))];
      events.push({ phrase: c.phrase, at, offset: c.t, dur: Math.min(c.dur, 0.7), gain: c.gain * (0.45 + 0.55 * (h.peak / top)), rate: 1 });
    }
    // Loop it: one time round is your rhythm plus the gap that would lead back
    // to its start (a whole number of beats if there is a beat to go by).
    // Short rhythms go round more often.
    const ats = events.map((e) => e.at), gaps = ats.slice(1).map((t, i) => t - ats[i]);
    let cycle = ats[ats.length - 1] + median(gaps);
    if (S.lock && pulse.grid) cycle = Math.max(1, Math.ceil(cycle / pulse.grid.beat - 0.05)) * pulse.grid.beat;
    const times = cycle < 1 ? 8 : cycle < 2.5 ? 4 : 2, one = events.slice();
    for (let k = 1; k < times; k++) for (const e of one) events.push({ ...e, at: e.at + k * cycle });
    const last = events[events.length - 1];
    return { label: 'Your rhythm, its sounds', why: `Your rhythm (${hits.length} hits), played ${times} times round with ${cast.length === 1 ? 'an older sound' : cast.length + ' older sounds'}.`,
      main: cast[0].phrase, total: last.at + last.dur, anchor: 0.004, events };
  },

  note(q) {
    const cands = fresh(others(q).filter((p) => p.startPitch != null));
    if (q.endPitch == null || !cands.length) return null;
    const fold = (d) => ((((d + 6) % 12) + 12) % 12) - 6; // nearest way round the octave
    const p = pick(cands, (c) => Math.abs(fold(q.endPitch - c.startPitch)) + 0.5 * durDist(q, c));
    const shift = fold(q.endPitch - p.startPitch), n = Math.round(Math.abs(shift));
    if (n === 0) return whole(p, 'Picks up your note', `You ended on ${noteName(q.endPitch)}. This one starts there.`);
    const rate = 2 ** (shift / 12);
    return { label: 'Picks up your note', main: p, total: p.duration / rate, anchor: p.first / rate,
      why: `You ended on ${noteName(q.endPitch)}. This one began on ${noteName(p.startPitch)}, so it is moved ${shift > 0 ? 'up' : 'down'} ${steps(n)} to start on your note.`,
      events: [{ phrase: p, at: 0, offset: 0, dur: p.duration / rate, gain: 1, rate }] };
  },

  tune(q) {
    const voices = others(q).flatMap((p) => p.cuts).filter((c) => c.pitch != null && c.dur >= 0.1);
    if (!q.tune || !voices.length) return null;
    const held = voices.filter((c) => c.held), v = any(held.length ? held : voices);
    const from = v.held ? v.held.t : v.t, avail = v.held ? v.held.dur : v.dur;
    const events = q.tune.map((n) => {
      let semis = n.midi - v.pitch;
      while (semis > 12) semis -= 12;
      while (semis < -12) semis += 12;
      const rate = 2 ** (semis / 12);
      return { phrase: v.phrase, at: n.t - q.tune[0].t, offset: from, dur: Math.min(n.dur, avail / rate), gain: v.gain, rate };
    });
    const last = events[events.length - 1];
    return { label: 'Your tune, another voice', why: `Your tune, sung back by an older sound (a ${noteName(v.pitch)}, moved to each of your notes).`,
      main: v.phrase, total: last.at + last.dur, anchor: 0, events };
  },

  length(q) {
    const c = fresh(others(q));
    if (!c.length) return null;
    const p = pick(c, (x) => durDist(q, x));
    return whole(p, 'Same length', `Yours lasted ${q.duration.toFixed(1)} s. So does this (${p.duration.toFixed(1)} s).`);
  },
  alike(q) {
    const c = fresh(others(q));
    if (!c.length) return null;
    const p = pick(c, (x) => dist(q.vec, x.vec));
    return whole(p, 'Something alike', `Yours was ${feelOf(q)}. This is the closest it has: ${feelOf(p)}.`);
  },
  contrast(q) {
    const c = fresh(others(q));
    if (!c.length) return null;
    const p = pick(c, (x) => -dist(q.vec, x.vec, 'length') + 0.25 * durDist(q, x));
    return whole(p, 'Something else', `Three alike in a row (${feelOf(q)}), so here is the least like them: ${feelOf(p)}.`);
  },
};

// Which move? Decided by what kind of sound you made, so the same kind of
// sound tends to get the same kind of answer.
async function choose(q) {
  if (bank.length === 1) return MOVES.echo(q);
  if (bank.length === 2) return MOVES.swap(q);
  const coin = Math.random();
  let plan = null;
  if (streak >= 2) { streak = 0; plan = MOVES.contrast(q); }
  else if (q.kind === 'hit') plan = MOVES.hit(q);
  else if (q.kind === 'rhythm') plan = coin < 0.8 ? MOVES.rhythm(q) : MOVES.length(q);
  else if (q.kind === 'tune') plan = coin < 0.55 ? MOVES.tune(q) || MOVES.note(q) : MOVES.note(q) || MOVES.tune(q);
  else if (q.kind === 'note') plan = coin < 0.7 ? MOVES.note(q) : MOVES.alike(q);
  else plan = coin < 0.5 ? (await byEar(q)) || MOVES.alike(q) : MOVES.length(q);
  return plan || MOVES.length(q) || MOVES.echo(q);
}

// ---------- the sound model (CLAP) ----------
// Loaded when the page opens, used on some turns only: it takes about as long
// to listen as a slow answer would, so most moves do without it.
let clap = null, feelEmb = null, clapMs = [];
function initClap() {
  clap = createClap((s) => { $('model').textContent = s === 'ready' ? 'ready' : s; });
  clap.whenReady.then(async (ok) => {
    if (!ok) return;
    feelEmb = await clap.embedText(FEEL_WORDS.map((w) => `a ${w} sound`));
    for (const p of bank) embed(p);
  });
}
function embed(p) {
  if (!clap || !clap.ready || p.embP) return;
  const t = performance.now();
  p.embP = clap.embedAudio(p.buffer.getChannelData(0), io.sr).then((e) => {
    clapMs.push(performance.now() - t);
    if (clapMs.length > 5) clapMs.shift();
    p.emb = e;
    return e;
  }).catch(() => null);
}
// The word (from a fixed list) that this sound matches more than the others do.
function feelWord(p) {
  const known = bank.filter((b) => b.emb);
  if (!feelEmb || !p.emb || known.length < 4) return null;
  let best = null;
  FEEL_WORDS.forEach((w, i) => {
    const vals = known.map((b) => dot(b.emb, feelEmb[i])), mean = vals.reduce((a, v) => a + v, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / vals.length) || 1e-6;
    const z = (dot(p.emb, feelEmb[i]) - mean) / sd;
    if (!best || z > best.z) best = { w, z };
  });
  return best.z > 0.5 ? best.w : null;
}
async function byEar(q) {
  const cands = fresh(others(q).filter((p) => p.emb));
  if (!clap || !clap.ready || cands.length < 3 || !q.embP || median(clapMs.length ? clapMs : [0]) > 900) return null;
  const e = await Promise.race([q.embP, new Promise((r) => setTimeout(() => r(null), 1100))]);
  if (!e) return null;
  const p = pick(cands, (c) => -dot(e, c.emb)), w = feelWord(p);
  return whole(p, 'By ear', `It listened closely this time. Of everything it has kept, this sounds most like yours${w ? ` (to it, ${w})` : ''}.`);
}

// ---------- speaking ----------
function speak(plan, meta, again) {
  const ctx = io.ensure();
  io.stopAll();
  let start = ctx.currentTime + 0.03, onBeat = false;
  if (!again && S.lock && pulse.grid) { start = pulse.nextBeat(start + plan.anchor) - plan.anchor; onBeat = true; }
  for (const ev of plan.events) io.play({ buffer: ev.phrase.buffer, when: start + ev.at, offset: ev.offset, dur: ev.dur, gain: ev.gain, rate: ev.rate });
  speakFrom = start; speakUntil = start + plan.total;
  setState('answering');
  if (again) { if (plan.turn) anim = { wave: plan.turn.waveEl, from: start, to: speakUntil }; return; }
  lastReply = plan.main;
  // from the end of your sound to the start of its answer, as heard in the room
  const gap = start + plan.anchor - meta.tEnd + roundTrip;
  const t = addTurn({ who: 'it', label: plan.label, bars: planBars(plan), note: plan.why, meta: `${gap.toFixed(2)} s after you${onBeat ? ', on the beat' : ''}`, replay: () => speak(plan, null, true) });
  plan.turn = t;
  anim = { wave: t.waveEl, from: start, to: speakUntil };
  // listen for its own answer coming back, to learn the round trip
  if (!S.headphones && plan.events.length === 1 && plan.events[0].rate === 1 && plan.total > 0.08) {
    const e = plan.events[0], x = e.phrase.buffer.getChannelData(0);
    calib = { start, until: speakUntil + 0.6, chunks: [], t0: null, ref: x.subarray(Math.floor(e.offset * io.sr), Math.floor((e.offset + Math.min(e.dur, 3)) * io.sr)) };
  } else calib = null;
}

// What the answer looks like: the pieces it is made of, laid out in time.
function planBars(plan) {
  const n = Math.max(6, Math.min(110, Math.round(plan.total * 18))), per = n / plan.total;
  const out = Array.from({ length: n }, () => ({ gap: true }));
  for (const ev of plan.events) {
    const b = ev.phrase.bars, semis = 12 * Math.log2(ev.rate);
    const i0 = Math.floor(ev.at * per), i1 = Math.max(i0 + 1, Math.round((ev.at + ev.dur) * per));
    for (let i = i0; i < i1 && i < n; i++) {
      const src = ev.offset + ((i - i0) / per) * ev.rate;
      const k = b[Math.min(b.length - 1, Math.floor((src / ev.phrase.duration) * b.length))];
      out[i] = { a: k.a, m: k.m != null ? k.m + semis : null, n: k.n };
    }
  }
  return out;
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
function addTurn({ who, label, bars, note, meta, replay }) {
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
  t.append(b, n);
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
  io.stopAll(); bank.length = 0; lastReply = prevHeard = null; streak = 0; pulse.reset();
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
  for (const key of ['headphones', 'lock']) {
    $(key).checked = S[key];
    $(key).onchange = (e) => { S[key] = e.target.checked; save(); if (key === 'lock' && !S.lock) pulse.reset(); };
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
initClap();
frame();
window.chat = { bank, S, pulse, io, get roundTrip() { return roundTrip; } }; // for poking at from the console
