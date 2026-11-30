// The page: lobby, camera, the room connection, and the wiring between the
// world worker, the other browsers, speech recognition and camera tracking.
import { WORLD } from './world/primitives.js';
import { WorldHost } from './world/host.js';
import { Mesh } from './rtc.js';
import { listen } from './speech.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

let room = params.get('room');
if (!room || !/^[a-z0-9-]{3,40}$/.test(room)) {
  room = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
  params.set('room', room);
  history.replaceState(null, '', `?${params}`);
}

const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
$('name').value = params.get('name') ?? store.get('worldchat-name') ?? '';

let ws = null;
let meId = null;
let hostId = null;
let stream = null;
let mesh = null;
let perception = null;
let percept = { hands: [], face: null, pose: null };
let speech = null;
const videos = new Map(); // id -> <video>
const state = { version: 0, status: '', kind: 'idle', needs: [], parts: 0, players: 0, cutouts: 0, aiCalls: 0, steps: [] };
window.__wc = state; // read by the end-to-end test
state.say = (text) => said(text, true); // stands in for speech recognition there

// Camera tracking models start downloading while the lobby is still showing,
// so that by the time someone joins there is little or nothing left to wait for.
let loadNote = 'Getting ready';
const showLoad = () => { $('loadtext').textContent = loadNote; };
const tracking = import('./perception.js');
const preloaded = tracking
  .then((m) => m.preload((done, total, label) => { loadNote = done < total ? `Loading ${label} (${done + 1} of ${total})` : 'Ready'; showLoad(); }))
  .catch((err) => { console.error('camera tracking failed to load', err); return ['cutout', 'hands', 'face', 'pose']; });

// ---- status line -------------------------------------------------------

const HINTS = [
  'give me a ball I can grab by pinching',
  'put us in outer space',
  'make sparks fly from my fingertips',
  'show what I say in a speech bubble',
  'make me huge when I open my mouth',
  'let me paint in the air by pinching',
  'make the speech bubbles say the opposite of what I said',
];
let hint = Math.floor(Math.random() * HINTS.length);
let statusAt = 0;
function setStatus(kind, text) {
  state.kind = kind;
  state.status = text;
  statusAt = performance.now();
  $('status').dataset.kind = kind;
  $('dot').dataset.kind = kind;
  $('status').textContent = text;
  if (kind !== 'building' && kind !== 'fixing') settleSteps();
}
const suggest = () => setStatus('idle', `Try saying: "${HINTS[hint++ % HINTS.length]}"`);
// A new suggestion now and then while nothing is happening.
setInterval(() => {
  if (!meId || state.ai === 'none' || state.ai === 'mock') return;
  const quiet = performance.now() - statusAt;
  if ((state.kind === 'idle' && quiet > 15000) || (state.kind === 'done' && quiet > 25000)) suggest();
}, 1000);

// The pieces of the change being written, as small pills beside the status line.
let stepsTimer = 0;
function showSteps(steps, chars) {
  clearTimeout(stepsTimer);
  state.steps = steps;
  const el = $('steps');
  el.classList.remove('fading');
  el.replaceChildren(...steps.map((st) => {
    const pill = document.createElement('span');
    pill.className = 'step';
    pill.dataset.state = st.state;
    pill.textContent = st.name;
    if (st.state === 'writing' && chars) { const n = document.createElement('small'); n.textContent = chars; pill.append(n); }
    return pill;
  }));
}
// When a change ends, its pills stay a few seconds and then fade away.
function settleSteps() {
  const el = $('steps');
  if (!el.childElementCount) return;
  for (const pill of el.children) if (pill.dataset.state === 'writing') pill.remove();
  clearTimeout(stepsTimer);
  stepsTimer = setTimeout(() => { el.classList.add('fading'); stepsTimer = setTimeout(() => el.replaceChildren(), 700); }, 5000);
}

// The quiet line on the right: what the world is made of and using right now.
const NEED_NAMES = { cutout: 'cutouts', hands: 'hands', face: 'faces', pose: 'bodies' };
function showInfo() {
  const bits = [];
  if (state.players) bits.push(`${state.players} here`);
  if (state.parts) bits.push(`${state.parts} part${state.parts === 1 ? '' : 's'}`);
  const using = state.needs.map((n) => NEED_NAMES[n]).filter(Boolean);
  if (using.length) bits.push(`tracking ${using.join(', ')}`);
  if (state.aiCalls) bits.push(`${state.aiCalls} AI call${state.aiCalls === 1 ? '' : 's'}`);
  $('info').textContent = bits.join(' · ');
}
let aiOpen = 0;
const showAsking = () => $('dot').classList.toggle('asking', aiOpen > 0);
let finalLine = '';
function setHeard(line, interim = '') {
  if (line != null) finalLine = line;
  const el = $('heard');
  el.textContent = finalLine;
  if (interim) { const s = document.createElement('span'); s.className = 'interim'; s.textContent = `${finalLine ? '  ' : ''}${interim}`; el.append(s); }
  $('dot').classList.toggle('hearing', !!interim);
}

// What this person says goes two ways: into the world (player.speech, live,
// word by word) and, once a sentence is finished, to the server to be checked
// for a request.
function said(text, final) {
  if (!text) return;
  host.send({ type: 'speech', text, final });
  if (final) send({ type: 'utter', text });
}

// ---- the world ---------------------------------------------------------

const send = (m) => { if (ws?.readyState === 1) ws.send(typeof m === 'string' ? m : JSON.stringify(m)); };
let lastState = '';
let lastStateAt = 0;

const host = new WorldHost($('stage'), {
  me(s) {
    const json = JSON.stringify({ ...s, ...percept, hasVideo: hasVideo() });
    const now = performance.now();
    if (json === lastState && now - lastStateAt < 2000) return;
    lastState = json;
    lastStateAt = now;
    send(`{"type":"state","s":${json}}`);
  },
  shared(json) { if (meId === hostId) send(`{"type":"shared","s":${json}}`); },
  error(m) { console.warn('world error', m); send({ type: 'error', version: m.version, module: m.module, message: m.message }); },
  // World code asked the small model something: pass it to the server, which enforces the limits.
  ai(m) {
    if (ws?.readyState !== 1) { host.send({ type: 'ai', id: m.id, text: null }); return; }
    aiOpen++;
    showAsking();
    send({ type: 'ai', id: m.id, prompt: m.prompt, system: m.system });
  },
  async needs(list) {
    state.needs = list;
    showInfo();
    if (!list.length && !perception) return;
    if (!perception) {
      const { Perception } = await tracking;
      perception ??= new Perception({
        own: () => videos.get(meId),
        videos: () => videos,
        onPercept(p) { percept = state.percept = p; sendPercept(); },
        onCutout(id, bitmap) { state.cutouts++; host.send({ type: 'frame', id, bitmap, cutout: true }, [bitmap]); },
        onProblem(kind, text) { if (kind === 'cutout') host.setCutoutBroken(true); setStatus('error', text); },
      });
    }
    perception.setNeeds(list);
  },
});

host.onCanvas = () => sendPercept(); // a replaced worker needs to hear this again

const hasVideo = () => !!stream?.getVideoTracks().some((t) => t.enabled && t.readyState === 'live');
const sendPercept = () => host.send({ type: 'percept', ...percept, hasVideo: hasVideo() });

// Each camera's frames go to the worker as bitmaps, small enough to be cheap.
function addVideo(id, mediaStream, muted) {
  removeVideo(id);
  const v = document.createElement('video');
  v.autoplay = true;
  v.playsInline = true;
  v.muted = muted;
  v.srcObject = mediaStream;
  $('videos').append(v);
  videos.set(id, v);
  v.play().catch(() => {});
  let busy = false;
  const step = () => {
    if (videos.get(id) !== v) return;
    if (!busy && v.videoWidth) {
      busy = true;
      const w = Math.min(480, v.videoWidth);
      createImageBitmap(v, { resizeWidth: w, resizeHeight: Math.round(w * v.videoHeight / v.videoWidth), resizeQuality: 'low' })
        .then((bitmap) => host.send({ type: 'frame', id, bitmap }, [bitmap]), () => {})
        .finally(() => { busy = false; });
    }
    v.requestVideoFrameCallback(step);
  };
  v.requestVideoFrameCallback(step);
}

function removeVideo(id) {
  const v = videos.get(id);
  if (!v) return;
  videos.delete(id);
  v.srcObject = null;
  v.remove();
  host.send({ type: 'frame', id, bitmap: null });
  host.send({ type: 'frame', id, bitmap: null, cutout: true });
}

// ---- the room ----------------------------------------------------------

function connect(name) {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?room=${room}`);
  ws.onopen = () => send({ type: 'hello', name });
  ws.onclose = (ev) => { if (meId || ev.reason) setStatus('error', ev.reason || 'Lost the connection. Reload to rejoin.'); };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    switch (m.type) {
      case 'welcome': {
        meId = m.id;
        hostId = m.hostId;
        state.meId = meId;
        state.version = m.program.version;
        state.parts = Object.keys(m.program.modules).length;
        state.ai = m.ai;
        host.setRoster(m.players, m.hostId);
        host.setShared(m.shared, true);
        host.setProgram(m.program);
        host.start(meId);
        for (const [id, s] of Object.entries(m.states)) host.send({ type: 'state', id, s });
        sendPercept();
        if (stream) addVideo(meId, stream, true);
        mesh = new Mesh({
          stream,
          signal: (to, data) => send({ type: 'signal', to, data }),
          onStream: (id, s) => (s ? addVideo(id, s, false) : removeVideo(id)),
        });
        for (const id of m.peers) mesh.call(id);
        state.players = m.players.length;
        $('model').replaceChildren(...(m.models ?? []).map((x) => new Option(x.label, x.id)));
        $('model').value = m.model;
        $('model').hidden = !m.models?.length;
        if (m.ai === 'none') setStatus('error', 'The server has no Claude key, so the world cannot change yet.');
        else if (m.ai === 'mock') setStatus('idle', 'Mock mode: canned answers only.');
        else suggest();
        showInfo();
        break;
      }
      case 'roster':
        hostId = m.hostId;
        host.setRoster(m.players, m.hostId);
        state.players = m.players.length;
        showInfo();
        if (m.left) mesh?.drop(m.left);
        break;
      case 'signal': mesh?.receive(m.from, m.data); break;
      case 'state': host.send({ type: 'state', id: m.id, s: m.s }); break;
      case 'shared': host.setShared(m.s); break;
      case 'program':
        state.version = m.version;
        state.parts = Object.keys(m.modules).length;
        host.setProgram({ version: m.version, modules: m.modules });
        showInfo();
        break;
      // Claude is writing: its plan, and a pill for each piece as it starts and lands.
      case 'progress':
        setStatus(m.fixing ? 'fixing' : 'building', m.fixing ? `That broke, trying again: ${m.text}` : m.plan ? `Building for ${m.by}: ${m.plan}` : `Making it for ${m.by}: ${m.text}`);
        showSteps(m.steps, m.chars);
        break;
      case 'checking': $('dot').classList.toggle('checking', m.n > 0); break;
      case 'ai':
        aiOpen = Math.max(0, aiOpen - 1);
        if (m.text) state.aiCalls++;
        showAsking();
        showInfo();
        host.send({ type: 'ai', id: m.id, text: m.text });
        break;
      case 'model': $('model').value = m.model; break;
      case 'heard': setHeard(`${m.name}: ${m.text}`); break;
      case 'status':
        if (m.kind === 'building') setStatus('building', `Making it for ${m.by}: ${m.text}`);
        else if (m.kind === 'fixing') setStatus('fixing', `That broke, trying again: ${m.text}`);
        else setStatus(m.kind, m.text);
        break;
    }
  };
}

const PRELOAD_WAIT_MS = 30_000;
let joining = false;
async function join(name) {
  if (joining) return;
  joining = true;
  store.set('worldchat-name', name);
  $('join').querySelector('button').hidden = true;
  $('loading').hidden = false;
  $('loadtext').textContent = 'Starting your camera';
  const audio = { echoCancellation: true, noiseSuppression: true };
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }, audio }); } catch {
    try { stream = await navigator.mediaDevices.getUserMedia({ audio }); } catch { stream = null; }
  }
  // Hold the door until tracking is ready (or clearly not coming), so the
  // call starts smooth instead of stalling the first time a hand is needed.
  showLoad();
  const failed = await Promise.race([preloaded, new Promise((r) => setTimeout(() => r(null), PRELOAD_WAIT_MS))]);
  if (failed === null) preloaded.then((late) => { if (late.includes('cutout')) host.setCutoutBroken(true); });
  else if (failed.includes('cutout')) host.setCutoutBroken(true);
  $('lobby').hidden = true;
  $('bar').hidden = false;
  connect(name);

  speech = listen({
    onInterim: (text) => { setHeard(null, text); said(text, false); },
    onFinal: (text) => said(text, true),
    onState(s) {
      const mic = $('mic');
      mic.setAttribute('aria-pressed', String(s === 'on'));
      mic.textContent = s === 'on' ? 'Listening' : s === 'unsupported' ? 'No speech here' : s === 'blocked' ? 'Mic blocked' : 'Not listening';
      mic.disabled = s === 'unsupported';
    },
  });
  if (params.get('listen') !== '0') speech.start();
}

$('join').addEventListener('submit', (ev) => { ev.preventDefault(); join($('name').value.trim() || 'Someone'); });
if (params.get('auto') === '1') join($('name').value.trim() || 'Someone');

$('ask').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const text = $('text').value.trim();
  if (!text) return;
  send({ type: 'ask', text });
  $('text').value = '';
  $('text').blur(); // so arrow keys go back to the world
});
$('model').addEventListener('change', () => { send({ type: 'model', model: $('model').value }); $('model').blur(); });
$('undo').addEventListener('click', () => send({ type: 'undo' }));
$('mic').addEventListener('click', () => { if ($('mic').getAttribute('aria-pressed') === 'true') speech?.stop(); else speech?.start(); });
$('invite').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}?room=${room}`;
  try { await navigator.clipboard.writeText(url); $('invite').textContent = 'Copied'; } catch { prompt('Copy this link', url); }
  setTimeout(() => { $('invite').textContent = 'Copy invite'; }, 1500);
});

// ---- input for the world ----------------------------------------------

const typing = (ev) => ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement;
const WORLD_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ']);
addEventListener('keydown', (ev) => {
  if (typing(ev) || ev.metaKey || ev.ctrlKey || ev.altKey || !meId) return;
  if (WORLD_KEYS.has(ev.key)) ev.preventDefault();
  if (!ev.repeat) host.send({ type: 'key', key: ev.key, down: true });
});
addEventListener('keyup', (ev) => { if (meId) host.send({ type: 'key', key: ev.key, down: false }); });
addEventListener('blur', () => host.send({ type: 'keysclear' }));

let pointerDown = false;
function pointer(ev) {
  const r = host.canvas?.getBoundingClientRect();
  if (!r?.width) return;
  host.send({ type: 'pointer', x: ((ev.clientX - r.left) / r.width) * WORLD.W, y: ((ev.clientY - r.top) / r.height) * WORLD.H, down: pointerDown });
}
$('stage').addEventListener('pointermove', pointer);
$('stage').addEventListener('pointerdown', (ev) => { pointerDown = true; pointer(ev); });
addEventListener('pointerup', (ev) => { pointerDown = false; pointer(ev); });
