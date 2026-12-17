// A language model that runs on this device (transformers.js, in a worker).
// These models are a few hundred megabytes and can only pick from the simple
// functions in tools.js, and they get it wrong fairly often: in a trial of 28
// spoken instructions the better one was exactly right on half. They are here
// to find out how far that goes. They need WebGPU.
import { TOOLS } from './tools.js';

const EXAMPLES = `You control a sampler that plays back the user's recorded sounds. The user speaks an instruction. Call the functions that carry it out. Several functions may be called for one instruction. If the user is just talking, singing or counting and is not asking you to change the playback, call nothing and reply with the single word: none

Examples:
"play it backwards" -> add_effect(effect="reverse")
"an octave down" -> change_pitch(semitones=-12)
"up a fifth" -> change_pitch(semitones=7)
"make it muffled" -> add_effect(effect="lowpass")
"sounds like a robot" -> add_effect(effect="robot")
"lose the reverb" -> remove_effect(effect="reverb")
"half as fast" -> change_speed(factor=0.5)
"all of them, with echo" -> choose_sounds(which="everything"), add_effect(effect="echo")
"turn it into a rising arpeggio" -> make_melody(shape="up")
"hi there" -> none`;

const gemmaMessages = (said) => [{ role: 'developer', content: 'You are a model that can do function calling with the following functions' }, { role: 'user', content: said }];
export const LOCAL_MODELS = {
  // FunctionGemma after fine-tuning on these functions (see finetune/); the repository is named in Settings
  tuned: { name: 'Your fine-tuned FunctionGemma, on this device', repo: null, gpu: 'fp16', gpuPlain: 'fp32', cpu: null, messages: gemmaMessages },
  lfm: { name: 'LFM2.5 350M, on this device (about 270 MB)', repo: 'onnx-community/LFM2.5-350M-ONNX', gpu: 'q4f16', gpuPlain: 'q4', cpu: null,
    messages: (said) => [{ role: 'system', content: EXAMPLES }, { role: 'user', content: said }] },
  gemma: { name: 'FunctionGemma 270M, on this device (about 570 MB)', repo: 'onnx-community/functiongemma-270m-it-ONNX', gpu: 'fp16', gpuPlain: 'q4', cpu: null,
    messages: gemmaMessages },
};

const value = (v) => (v == null ? v : /^-?\d*\.?\d+$/.test(v.trim()) ? +v : v.trim().replace(/^["']|["']$/g, ''));
// Both ways these models write calls:
//   <|tool_call_start|>[add_effect(effect="echo"), change_pitch(semitones=-12)]<|tool_call_end|>
//   <start_function_call>call:add_effect{effect:<escape>echo<escape>}<end_function_call>
export function parseCalls(text) {
  const calls = [];
  for (const m of text.matchAll(/call:(\w+)\{([^}]*)\}/g)) {
    const args = {};
    for (const a of m[2].matchAll(/(\w+):(?:<escape>(.*?)<escape>|([^,}]+))/g)) args[a[1]] = value(a[2] ?? a[3]);
    calls.push({ name: m[1], args });
  }
  if (calls.length) return calls;
  const block = /<\|tool_call_start\|>(.*?)(<\|tool_call_end\|>|$)/s.exec(text);
  for (const m of (block ? block[1] : '').matchAll(/(\w+)\(([^)]*)\)/g)) {
    const args = {};
    for (const a of m[2].matchAll(/(\w+)\s*=\s*("[^"]*"|'[^']*'|[^,]+)/g)) args[a[1]] = value(a[2]);
    calls.push({ name: m[1], args });
  }
  return calls;
}

export function createLocal(onStatus) {
  let worker = null, loaded = null, ready = false, nextId = 1, messages = null;
  const waiting = new Map();
  async function load(key, repo) {
    if (loaded === key + repo) return;
    key = String(key);
    if (worker) worker.terminate();
    for (const w of waiting.values()) w({ error: 'the model was changed' });
    waiting.clear();
    const tag = loaded = key + repo; ready = false;
    onStatus('loading');
    // WebGPU if there really is a graphics adapter; the half-size weights if it can do 16-bit maths
    const adapter = navigator.gpu ? await navigator.gpu.requestAdapter().catch(() => null) : null;
    if (loaded !== tag) return;
    const m = { ...LOCAL_MODELS[key] }, Q = new URLSearchParams(location.search);
    if (!m.repo) m.repo = (repo || '').trim();
    if (!m.repo) { loaded = null; onStatus('not loaded: name your model’s Hugging Face repository below'); return; }
    const gpu = !!adapter, f16 = gpu && adapter.features.has('shader-f16');
    // Without WebGPU the small files do not load, and the one that does took 30 s an instruction when tried.
    if (!gpu && !m.cpu && !new URLSearchParams(location.search).get('device')) { loaded = null; onStatus('not loaded: it needs WebGPU, which this browser does not have (recent Chrome, Edge or Safari do). Using the plain words instead'); return; }
    messages = m.messages;
    const mine = worker = new Worker(new URL('./local-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (worker !== mine) return;
      if (data.status) onStatus(data.status);
      else if (data.ready) { ready = true; onStatus(gpu ? 'ready' : 'ready, but slow (a few seconds an instruction): this browser has no WebGPU'); }
      else if (data.failed) { loaded = null; onStatus('could not load: ' + data.failed); }
      else if (waiting.has(data.id)) { waiting.get(data.id)(data); waiting.delete(data.id); }
    };
    worker.onerror = (e) => { loaded = null; onStatus('could not start: ' + (e.message || 'worker error')); };
    // for trying things out: ?device=wasm|webgpu  ?dtype=q4|q4f16|fp16|q8|fp32
    worker.postMessage({ load: { repo: m.repo, device: Q.get('device') || (gpu ? 'webgpu' : 'wasm'), dtype: Q.get('dtype') || (f16 ? m.gpu : gpu ? m.gpuPlain : m.cpu) } });
  }
  // Resolves to { calls, text } or { error }.
  function decide(said) {
    if (!ready) return Promise.resolve({ error: 'not ready' });
    const id = nextId++;
    return new Promise((resolve) => {
      waiting.set(id, (d) => resolve(d.error ? { error: d.error } : { calls: parseCalls(d.text), text: d.text }));
      worker.postMessage({ id, messages: messages(said), tools: TOOLS });
    });
  }
  return { load, decide, get ready() { return ready; }, drop() { if (worker) worker.terminate(); worker = null; loaded = null; ready = false; } };
}
