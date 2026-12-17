// Echolaliator, speakerphone version: you make a sound, it plays your own
// sounds back, and you tell it out loud how to change what it plays.
//
//   microphone -> phrases (the bank) ----------------------------+
//             \-> speech recogniser -> words -> language model   |
//                                          -> a patch (patch.js) -> one clip -> loudspeaker
//
// The conversation is strictly back and forth. The states:
//   off        nothing open. Start -> listening.
//   listening  waiting for a sound.                       a sound -> hearing
//   hearing    recording a phrase.                        silence -> thinking
//   thinking   if there were words, waiting for them and for the model's patch;
//              then the patch is run over the bank.       clip ready -> answering
//   answering  playing. The microphone is ignored.        clip over -> listening
// Stop goes from any state to off: it stops the sound, drops a patch that is
// still on its way, and closes the microphone.
import { analyze, noteName, detectPitch, hzToMidi } from '../analysis.js';
import { createAudioIO } from '../shared/audio-io.js';
import { Segmenter, rmsDb } from '../shared/segmenter.js';
import { makePhrase, pitchColor } from '../shared/phrase.js';
import { run, outline, START_PATCH, DEFAULT_SECONDS } from './patch.js';
import { resample } from './dsp.js';
import { createBrain, byKeyword, MODELS, KEYWORDS } from './brain.js';
import { createLocal, LOCAL_MODELS } from './local.js';
import { applyCalls, compile, summarize, START, TOOLS, HELP, CHAIN, RULES } from './tools.js';
import { DOCS } from './patch.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// brain: 'lfm' | 'gemma' (on this device, see local.js), a Claude model id (needs a key), or 'words'
// auto: the listening level sets itself from the room; otherwise it is `threshold`
const DEFAULTS = { pause: 0.7, key: '', brain: 'lfm', tunedRepo: '', auto: true, threshold: -40 };
const STORE = 'echolaliator-speakerphone-v1';
const S = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(STORE) || '{}'));
const save = () => localStorage.setItem(STORE, JSON.stringify(S));
const MAX_BANK = 80;

// ---------- state ----------
const bank = [];
let patch = START_PATCH, summary = 'Your newest sound, as it was';
let settings = START; // what the on-device model edits; null after a patch it did not make
const history = []; // earlier patches, for "go back"
const recent = []; // what was said and what came of it, for the model
let seg = null, started = false, state = 'off', epoch = 0; // epoch changes on Stop, so late results are dropped
let speakUntil = 0, listenFrom = 0, asking = null;
let floorDb = -60, threshold = -46, levelDb = -100, shownDb = -100, livePitch = 0;
const levels = new Float32Array(300); // the last three seconds or so of microphone levels
let levelN = 0, levelI = 0, settleUntil = 0, spreadDb = 0, topDb = -100;
const live = new Float32Array(4096);
let liveBars = [], livePeak = 0, liveChunks = 0, anim = null;

const io = createAudioIO({ onChunk });
const brain = createBrain();
const local = createLocal((status) => { $('localStatus').textContent = status; });
const isLocal = () => S.brain in LOCAL_MODELS;

const STATES = { off: 'Off', listening: 'Listening', hearing: 'Hearing you', thinking: 'Thinking', answering: 'Answering' };
function setState(s) {
  state = s;
  $('state').textContent = STATES[s];
  $('state').className = 'state ' + s;
}

// ---------- the speech recogniser ----------
// The browser's own (Chrome, Edge, Safari). It is switched off while the
// page is playing, so it never hears the answers.
function createEars() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const status = (t) => { $('earsStatus').textContent = t; };
  if (!SR) { status('not available in this browser, so it cannot hear words (try Chrome, Edge or Safari, or type instructions below)'); return null; }
  let rec = null, on = false, finals = [], interim = '', lastAt = 0, wake = null;
  const make = () => {
    rec = new SR();
    rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || 'en-US';
    rec.onresult = (e) => {
      if (!on) return;
      interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const text = e.results[i][0].transcript.trim();
        if (!text) continue;
        if (e.results[i].isFinal) finals.push(text); else interim += (interim ? ' ' : '') + text;
      }
      lastAt = performance.now();
      if (!interim && wake) wake();
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { on = false; status('blocked: allow speech recognition for this page'); }
      else if (e.error === 'network') status('cannot reach the recognition service');
    };
    rec.onend = () => { if (on) { try { rec.start(); } catch {} } }; // it stops by itself now and then
  };
  return {
    start() { if (on) return; on = true; finals = []; interim = ''; make(); try { rec.start(); status('on'); } catch { status('could not start'); } },
    stop() { on = false; finals = []; interim = ''; if (wake) wake(); if (rec) { try { rec.abort(); } catch {} } },
    // Called as a sound starts: words from well before it belong to nothing.
    fresh() { if (performance.now() - lastAt > 1500) { finals = []; interim = ''; } },
    get heardSomething() { return finals.length > 0 || !!interim; },
    get soFar() { return [...finals, interim].filter(Boolean).join(' '); },
    // The words of the phrase that has just ended. If the recogniser is still
    // making up its mind, give it up to `ms` to finish.
    async words(ms) {
      if (interim || performance.now() - lastAt < 400) {
        await Promise.race([new Promise((r) => { wake = r; }), wait(ms)]);
        wake = null;
      }
      const text = [...finals, interim].filter(Boolean).join(' ').trim();
      finals = []; interim = '';
      return text;
    },
  };
}
let ears = null;

// ---------- hearing ----------
function onChunk(chunk, t) {
  levelDb = rmsDb(chunk);
  live.copyWithin(0, chunk.length);
  live.set(chunk, live.length - chunk.length);
  if (!seg) return;
  if (state !== 'listening' && state !== 'hearing') { seg.reset(); return; }
  if (t < listenFrom) return; // the tail of its own answer, still in the room
  followRoom(t);
  if (t < settleUntil) return; // just switched on: measure the room before listening for anything
  const ev = seg.feed(chunk, levelDb, t);
  if (ev === 'start') { topDb = levelDb; setState('hearing'); if (ears) ears.fresh(); liveBars = []; livePeak = 0; liveChunks = 0; }
  else if (ev === 'end') { liveBars = []; if (state === 'hearing') setState('listening'); }
  if (seg.active) {
    if (levelDb > topDb) topDb = levelDb;
    for (let i = 0; i < chunk.length; i++) livePeak = Math.max(livePeak, Math.abs(chunk[i]));
    if (++liveChunks % 5 === 0) {
      liveBars.push({ a: Math.sqrt(Math.min(1, livePeak * 2.5)), m: livePitch ? hzToMidi(livePitch) : null });
      if (liveBars.length > 110) liveBars.shift();
      livePeak = 0;
    }
  }
}
// The listening level, set from the room. The room's own noise is taken to be
// the quietest tenth of the last three seconds. That drops at once when the
// room goes quiet and creeps up (3 dB a second) when it gets noisier, so a
// steady noise cannot hold a recording open for long, and a held note is not
// mistaken for the room. A sound counts when it is 10 to 18 dB above that.
function followRoom(t) {
  levels[levelI] = levelDb;
  levelI = (levelI + 1) % levels.length;
  levelN = Math.min(levelN + 1, levels.length);
  if (levelI % 10 || levelN < 20) return;
  const sorted = Float32Array.from(levels.subarray(0, levelN)).sort(), low = sorted[Math.floor(levelN * 0.1)];
  // An uneven noise (typing, traffic) needs more room above it than a steady hum does.
  const spread = Math.min(sorted[Math.floor(levelN * 0.4)] - low, spreadDb + 0.2);
  spreadDb = t < settleUntil ? sorted[Math.floor(levelN * 0.4)] - low : spread;
  floorDb = low < floorDb || t < settleUntil ? low : Math.min(low, floorDb + 0.3);
  threshold = S.auto ? Math.max(-62, Math.min(-18, floorDb + Math.max(10, Math.min(18, 3 * spreadDb)))) : S.threshold;
}
// Once a sound is under way it has to stay within 30 dB of its own loudest
// moment, so the room's murmur after a loud phrase does not hold it open.
const hearingLevel = () => (seg && seg.active && S.auto ? Math.max(threshold, topDb - 30) : threshold);
// While words are arriving, wait a little longer before deciding you have finished.
const segConfig = () => ({ threshold: hearingLevel(), minDur: 0.05, minLoud: 5, maxDur: 20, pause: ears && ears.heardSomething ? Math.max(S.pause, 0.9) : S.pause });

function describe(p) {
  if (p.words) return null;
  const n = p.cuts.length;
  if (p.tune) return `a tune: ${p.tune.slice(0, 6).map((x) => noteName(x.midi)).join(' ')}${p.tune.length > 6 ? ' …' : ''}`;
  if (n >= 3) return `${n} sounds in a row`;
  if (p.medPitch != null && p.voiced > 0.45) return `a note, ${noteName(p.medPitch)}`;
  return `a sound, ${p.duration.toFixed(1)} s`;
}

async function onPhrase(samples) {
  const my = epoch;
  setState('thinking');
  const p = makePhrase(samples, io.sr, io.ctx, { fine: true });
  p.words = '';
  bank.push(p);
  if (bank.length > MAX_BANK) bank.shift();
  const turn = addTurn({ who: 'you', bars: p.bars, replay: () => play(p.buffer.getChannelData(0), null) });
  const words = ears ? await ears.words(1200) : '';
  if (my !== epoch) return;
  if (ears) ears.stop();
  p.words = words;
  if (words) turn.noteEl.append('You said ', el('q', '', words));
  else turn.noteEl.textContent = 'Heard ' + describe(p) + '.';
  showBank();
  if (words) await instruct(words, my);
  if (my !== epoch) return;
  answer();
}

// ---------- understanding ----------
function bankFacts() {
  const notes = bank.flatMap((p) => p.cuts), pitched = notes.filter((n) => n.pitch != null).map((n) => n.pitch), last = bank[bank.length - 1];
  return {
    phrases: bank.length, notes: notes.length, pitched_notes: pitched.length,
    lowest_note: pitched.length ? noteName(Math.min(...pitched)) : null, highest_note: pitched.length ? noteName(Math.max(...pitched)) : null,
    seconds_in_all: +bank.reduce((s, p) => s + p.duration, 0).toFixed(1), phrases_with_words: bank.filter((p) => p.words).length,
    newest: last ? { seconds: +last.duration.toFixed(2), notes: last.cuts.length, words: last.words || null } : null,
  };
}
const check = (candidate) => { run(candidate, bank.length ? bank : [silentPhrase()], io.sr); };
function silentPhrase() { // something to try a patch on before anything has been recorded
  const buffer = io.ctx.createBuffer(1, Math.round(io.sr * 0.5), io.sr);
  return { id: 0, buffer, words: '', duration: 0.5, medPitch: 60, loudDb: -30, centroid: 1000, flatness: 0.1, cuts: [{ t: 0, dur: 0.25, index: 0, pitch: 60, peak: 0.1, centroid: 1000, flat: 0.1 }] };
}

// Work out whether the words change how it answers, and if so, change it.
async function instruct(words, my) {
  const stateNow = { patch, summary, recent: recent.slice(-6), previous_patches: history.slice(-3).map((h) => ({ patch: h.patch, summary: h.summary })), bank: bankFacts() };
  const t = performance.now();
  let result;
  if (isLocal() && local.ready) result = await askLocal(words);
  else if (!isLocal() && S.brain !== 'words' && S.key) {
    asking = new AbortController();
    result = await brain.decide({ key: S.key, model: S.brain, heard: words, state: stateNow, check, signal: asking.signal });
    asking = null;
  } else result = byKeyword(words, stateNow);
  result.ms = result.viaModel ? performance.now() - t : 0;
  if (my !== epoch) return;
  if (result.error) addSys(result.error);
  if (result.undo) {
    const back = history.pop();
    if (back) { ({ patch, summary, settings } = back); recent.push({ heard: words, did: 'went back to: ' + summary }); addChange(result.ms); showNow(); }
  } else if (result.patch) {
    history.push({ patch, summary, settings });
    if (history.length > 12) history.shift();
    patch = result.patch; summary = result.summary; settings = result.settings || null;
    recent.push({ heard: words, did: summary });
    addChange(result.ms);
    showNow();
  } else recent.push({ heard: words, did: 'kept the patch' });
  if (recent.length > 12) recent.shift();
}

// The on-device model calls simple functions (tools.js); they edit the
// settings, and the settings become the patch.
async function askLocal(words) {
  const r = await local.decide(words);
  if (r.error) return { error: 'The on-device model failed: ' + r.error };
  const done = applyCalls(settings || START, r.calls, words);
  if (!done) return { ...byKeyword(words, { patch }), viaModel: true }; // it called nothing: a plain word may still do
  if (done.undo) return { undo: true, viaModel: true };
  return { patch: compile(done.settings), summary: summarize(done.settings), settings: done.settings, viaModel: true };
}

// ---------- answering ----------
function answer() {
  if (!bank.length) { resume(); return; }
  let x;
  try { x = run(patch, bank, io.sr); } catch (err) { addSys('That patch broke (' + err.message + '). Back to plain copying.'); patch = START_PATCH; summary = 'Your newest sound, as it was'; showNow(); x = run(patch, bank, io.sr); }
  if (x.length < 64) { resume(); return; }
  const turn = addTurn({ who: 'it', bars: quickBars(x), note: summary, meta: `${(x.length / io.sr).toFixed(1)} s`, replay: () => play(x, turn) });
  play(x, turn);
  setTimeout(() => { // colour the picture by pitch once the sound is on its way
    const a = analyze(x.length > io.sr * 12 ? x.subarray(0, io.sr * 12) : x, io.sr);
    if (x.length <= io.sr * 12) fillWave(turn.waveEl, a.bars);
  }, 60);
}
function play(x, turn) {
  const ctx = io.ensure(), my = epoch;
  io.stopAll();
  if (ears) ears.stop();
  const buffer = ctx.createBuffer(1, x.length, io.sr);
  buffer.copyToChannel(x, 0);
  const start = ctx.currentTime + 0.04;
  io.play({ buffer, when: start, dur: buffer.duration });
  speakUntil = start + buffer.duration;
  if (started) setState('answering');
  if (turn) anim = { wave: turn.waveEl, from: start, to: speakUntil };
  clearTimeout(play.timer);
  play.timer = setTimeout(() => { if (my === epoch) resume(); }, (speakUntil - ctx.currentTime) * 1000 + 60);
}
// Back to listening, once the last of the answer has left the room.
function resume() {
  if (!started) return;
  listenFrom = io.ctx.currentTime + io.roundTripGuess() + 0.2;
  if (seg) seg.reset();
  if (ears) ears.start();
  setState('listening');
}

function quickBars(x) {
  const n = Math.max(6, Math.min(110, Math.round((x.length / io.sr) * 18))), bars = [];
  let peak = 1e-6;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  for (let b = 0; b < n; b++) {
    let m = 0;
    for (let i = Math.floor((b * x.length) / n), e = Math.floor(((b + 1) * x.length) / n); i < e; i++) m = Math.max(m, Math.abs(x[i]));
    bars.push({ a: Math.sqrt(m / peak), m: null });
  }
  return bars;
}

// ---------- the conversation on screen ----------
function barEl(b) {
  const s = el('span');
  s.style.height = Math.max(3, Math.round(b.a * 40)) + 'px';
  if (b.m != null) s.style.background = pitchColor(b.m);
  else if (b.n) s.className = 'noisy';
  return s;
}
const fillWave = (w, bars) => w.replaceChildren(...bars.map(barEl));
function addTurn({ who, bars, note, meta, replay }) {
  const t = el('div', 'turn ' + who), b = el('button', 'bubble'), w = el('div', 'wave');
  b.setAttribute('aria-label', (who === 'you' ? 'Your sound' : 'Its answer') + ': play again');
  b.onclick = replay;
  fillWave(w, bars);
  b.append(w);
  t.waveEl = w;
  t.noteEl = el('p', 'note', note || '');
  t.append(b, t.noteEl);
  if (meta) t.append(el('p', 'meta', meta));
  push(t);
  return t;
}
const addSys = (text) => push(el('p', 'sys', text));
const chips = (p) => { const c = el('div', 'chips'); for (const name of outline(p)) c.append(el('span', '', name)); return c; };
function addChange(ms) {
  const box = el('div', 'sys change');
  box.append(el('b', '', 'From now on: '), summary, chips(patch));
  if (ms) box.append(el('p', 'meta', `worked out in ${(ms / 1000).toFixed(1)} s`));
  push(box);
}
function push(node) {
  $('turns').append(node);
  while ($('turns').children.length > 80) $('turns').firstChild.remove();
  $('talk').scrollTop = $('talk').scrollHeight;
  return node;
}
function showNow() {
  $('nowText').textContent = summary;
  $('nowMax').textContent = `answers up to ${+(patch.max_seconds || DEFAULT_SECONDS)} s`;
  $('nowSteps').replaceWith(Object.assign(chips(patch), { id: 'nowSteps' }));
}
function showBank() {
  const secs = bank.reduce((s, p) => s + p.duration, 0);
  $('bankInfo').textContent = bank.length ? `${bank.length} recording${bank.length === 1 ? '' : 's'} kept, ${secs.toFixed(0)} s in all (the newest ${MAX_BANK} are kept)` : 'Nothing kept yet';
}

// ---------- start, stop ----------
async function start() {
  if (started) return;
  $('intro').hidden = true;
  io.ensure();
  try { await io.openMic(); } catch (err) { addSys('Could not open the microphone: ' + err.message); return; }
  if (!seg) seg = new Segmenter(io.sr, segConfig, onPhrase);
  if (!ears) ears = createEars();
  started = true;
  $('mic').classList.add('on');
  $('mic').setAttribute('aria-pressed', 'true');
  $('micLabel').textContent = 'Stop';
  if (isLocal()) local.load(S.brain, S.tunedRepo);
  levelN = levelI = 0; settleUntil = io.ctx.currentTime + 0.7;
  if (!bank.length && !$('turns').children.length) addSys('Listening. Make a sound, or tell it what to do.');
  resume();
}
function stop() {
  epoch++;
  started = false;
  if (asking) asking.abort();
  clearTimeout(play.timer);
  io.stopAll(); io.closeMic();
  if (ears) ears.stop();
  if (seg) seg.reset();
  liveBars = []; levelDb = -100; anim = null;
  $('mic').classList.remove('on');
  $('mic').setAttribute('aria-pressed', 'false');
  $('micLabel').textContent = 'Start';
  setState('off');
}

// ---------- the sound bank as a file ----------
function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function exportBank() {
  const phrases = bank.map((p) => {
    const x = p.buffer.getChannelData(0), pcm = new Int16Array(x.length);
    for (let i = 0; i < x.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767)));
    return { words: p.words || '', at: p.at, pcm: b64(new Uint8Array(pcm.buffer)) };
  });
  const blob = new Blob([JSON.stringify({ app: 'echolaliator-speakerphone', version: 1, sampleRate: io.sr, patch, summary, phrases })], { type: 'application/json' });
  const a = el('a');
  a.href = URL.createObjectURL(blob);
  a.download = `sound-bank-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function importBank(file) {
  io.ensure();
  let data;
  try { data = JSON.parse(await file.text()); } catch { addSys('That file could not be read.'); return; }
  if (!data || !Array.isArray(data.phrases)) { addSys('That file is not a sound bank.'); return; }
  let n = 0;
  for (const f of data.phrases) {
    try {
      const bytes = Uint8Array.from(atob(f.pcm), (c) => c.charCodeAt(0)), pcm = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
      let x = Float32Array.from(pcm, (v) => v / 32767);
      if (data.sampleRate && data.sampleRate !== io.sr) x = resample(x, data.sampleRate / io.sr);
      if (x.length < io.sr * 0.05) continue;
      const p = makePhrase(x, io.sr, io.ctx, { fine: true });
      p.words = f.words || '';
      bank.push(p);
      n++;
    } catch {}
  }
  while (bank.length > MAX_BANK) bank.shift();
  if (data.patch) { try { check(data.patch); patch = data.patch; summary = data.summary || 'A loaded patch'; settings = null; } catch {} }
  showNow(); showBank();
  addSys(`Loaded ${n} recording${n === 1 ? '' : 's'}.`);
}

// ---------- settings ----------
function buildUI() {
  $('mic').onclick = () => (started ? stop() : start());
  $('introStart').onclick = start;
  $('introKey').textContent = isLocal() ? `To understand you it downloads a small language model the first time (${(LOCAL_MODELS[S.brain].name.match(/about \d+ MB/) || ['a few hundred MB'])[0]}), which then runs on this device. Until it is ready, and whenever it is unsure, a few plain words still work. Other choices are in Settings.` : '';
  $('introKey').hidden = !isLocal();
  $('keywords').textContent = KEYWORDS;
  const sheet = (open) => { $('sheet').hidden = !open; (open ? $('closeSheet') : $('menu')).focus(); };
  $('menu').onclick = () => { $('intro').hidden = true; sheet($('sheet').hidden); };
  $('closeSheet').onclick = () => sheet(false);
  $('sheet').onkeydown = (e) => { if (e.key === 'Escape') sheet(false); };
  $('scrim').onclick = () => sheet(false);

  $('key').value = S.key;
  $('key').onchange = (e) => { S.key = e.target.value.trim(); save(); };
  for (const id of ['lfm', 'gemma', 'tuned']) $('model').append(Object.assign(el('option', '', LOCAL_MODELS[id].name), { value: id }));
  for (const m of MODELS) $('model').append(Object.assign(el('option', '', m.name + ', needs a key'), { value: m.id }));
  $('model').append(Object.assign(el('option', '', 'Nothing: a few plain words only'), { value: 'words' }));
  if (![...$('model').options].some((o) => o.value === S.brain)) S.brain = DEFAULTS.brain;
  $('model').value = S.brain;
  $('model').onchange = (e) => {
    S.brain = e.target.value; save();
    $('tunedField').hidden = S.brain !== 'tuned';
    if (isLocal()) { if (started) local.load(S.brain, S.tunedRepo); } else { local.drop(); $('localStatus').textContent = 'not in use'; }
  };
  $('typeForm').onsubmit = async (e) => {
    e.preventDefault();
    const words = $('typed').value.trim();
    if (!words) return;
    $('typed').value = '';
    sheet(false);
    io.ensure();
    const my = epoch;
    push(Object.assign(el('p', 'note'), { textContent: '' })).append('You typed ', el('q', '', words));
    await instruct(words, my);
    if (my === epoch && bank.length && (state === 'listening' || state === 'off')) answer();
  };

  $('tunedField').hidden = S.brain !== 'tuned';
  $('tunedRepo').value = S.tunedRepo;
  $('tunedRepo').onchange = (e) => { S.tunedRepo = e.target.value.trim(); save(); if (started && S.brain === 'tuned') local.load('tuned', S.tunedRepo); };

  // the listening level: sets itself, until the mark on the meter is dragged
  $('threshold').value = S.auto ? threshold : S.threshold;
  $('threshold').oninput = (e) => { S.auto = false; S.threshold = threshold = +e.target.value; $('auto').checked = false; save(); };
  $('auto').checked = S.auto;
  $('auto').onchange = (e) => { S.auto = e.target.checked; if (!S.auto) S.threshold = threshold; save(); };
  if (!S.auto) threshold = S.threshold;

  buildGuide();
  const guide = (open) => { $('guide').hidden = !open; (open ? $('closeGuide') : $('help')).focus(); };
  $('help').onclick = () => { $('intro').hidden = true; guide($('guide').hidden); };
  $('closeGuide').onclick = () => guide(false);
  $('guideScrim').onclick = () => guide(false);
  $('guide').onkeydown = (e) => { if (e.key === 'Escape') guide(false); };

  const pause = $('pause'), show = () => { $('pauseOut').textContent = S.pause.toFixed(2) + ' s'; };
  pause.value = S.pause; show();
  pause.oninput = () => { S.pause = +pause.value; save(); show(); };

  $('export').onclick = exportBank;
  $('import').onclick = () => $('importFile').click();
  $('importFile').onchange = (e) => { if (e.target.files[0]) importBank(e.target.files[0]); e.target.value = ''; };
  $('clear').onclick = () => {
    if (!confirm('Forget every sound it has kept, and go back to plain copying?')) return;
    io.stopAll(); bank.length = 0; history.length = 0; recent.length = 0;
    patch = START_PATCH; summary = 'Your newest sound, as it was'; settings = START;
    $('turns').replaceChildren();
    showNow(); showBank(); sheet(false);
  };
  showNow();
}

// ---------- what to say ----------
// Written out from the functions themselves (tools.js), so it cannot drift.
function buildGuide() {
  const list = $('guideFns');
  for (const { function: f } of TOOLS) {
    const [title, say] = HELP[f.name] || [f.name, ''], props = Object.entries(f.parameters.properties), item = el('div', 'fn');
    item.append(el('h4', '', title), el('code', '', `${f.name}(${props.map(([k]) => (f.parameters.required.includes(k) ? k : k + '?')).join(', ')})`), el('p', '', f.description));
    for (const [k, v] of props) {
      const row = el('p', 'param');
      row.append(el('code', '', k), ` ${v.type}${f.parameters.required.includes(k) ? '' : ', optional'}. ${v.description}`);
      if (v.enum) row.append(el('span', 'values', v.enum.join(' · ')));
      item.append(row);
    }
    item.append(el('p', 'say', 'Say: ' + say));
    list.append(item);
  }
  for (const [name, what] of CHAIN) { const li = el('li', '', what + ' '); li.append(el('code', '', name)); $('guideChain').append(li); }
  for (const r of RULES) $('guideRules').append(el('li', '', r));
  $('guideDocs').textContent = DOCS;
}

// ---------- every frame: the meter, the sound being made, the playhead ----------
let tick = 0, liveDrawn = 0;
function frame() {
  requestAnimationFrame(frame);
  const now = io.ctx ? io.ctx.currentTime : 0, pos = (db) => Math.max(0, Math.min(1, (db + 70) / 60)) * 100 + '%';
  if (io.ctx && tick++ % 3 === 0) livePitch = state === 'hearing' ? detectPitch(live, io.sr) : 0;
  // the meter jumps up with the sound and falls back smoothly
  const target = started ? levelDb : -100;
  shownDb = target > shownDb ? shownDb + (target - shownDb) * 0.5 : Math.max(target, shownDb - 0.6);
  $('level').style.width = pos(shownDb);
  $('level').classList.toggle('loud', state === 'hearing' || (state === 'listening' && shownDb > threshold));
  if (S.auto && document.activeElement !== $('threshold')) $('threshold').value = threshold;

  const showLive = state === 'hearing' && liveBars.length > 0;
  if ($('live').hidden === showLive) { $('live').hidden = !showLive; if (showLive) $('talk').scrollTop = $('talk').scrollHeight; }
  if (showLive) {
    const w = $('liveWave');
    if (liveDrawn > liveBars.length || liveBars.length >= 110) { w.replaceChildren(); liveDrawn = 0; }
    for (; liveDrawn < liveBars.length; liveDrawn++) w.append(barEl(liveBars[liveDrawn]));
    const soFar = ears ? ears.soFar : '';
    if ($('liveWords').textContent !== soFar) $('liveWords').textContent = soFar;
  } else if (liveDrawn) { liveDrawn = 0; $('liveWave').replaceChildren(); $('liveWords').textContent = ''; }

  if (anim) {
    const kids = anim.wave.children, k = ((now - anim.from) / (anim.to - anim.from)) * kids.length, done = now >= anim.to;
    for (let i = 0; i < kids.length; i++) kids[i].classList.toggle('dim', !done && i > k);
    if (done) anim = null;
  }
}

buildUI();
frame();
// for poking at from the console, and for tests
window.speakerphone = { bank, S, io, run, get patch() { return patch; }, set patch(p) { patch = p; showNow(); }, instruct: (w) => instruct(w, epoch), answer, onPhrase: (x) => onPhrase(x), start, stop, get state() { return state; } };
