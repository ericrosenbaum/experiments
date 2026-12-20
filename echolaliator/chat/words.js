// Main-thread side of the speech recogniser. Recordings queue up and are
// transcribed one at a time in a worker, so nothing here ever holds up an
// answer: the words turn up a second or two later and are kept for next time.
async function to16k(samples, sr) {
  const off = new OfflineAudioContext(1, Math.ceil((samples.length * 16000) / sr), 16000);
  const buf = off.createBuffer(1, samples.length, sr);
  buf.copyToChannel(samples, 0);
  const src = off.createBufferSource();
  src.buffer = buf; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);
}

// Things the recogniser writes when there was no speech at all.
const NOT_WORDS = /^[\[(].*[\])]$|^[^a-z0-9\u00c0-\uffff]*$/i;

// What comes back for a recording that lasted `duration` seconds:
// [{ text, t, dur }], with anything that is not a word left out.
export function cleanWords(chunks, duration) {
  const out = [];
  for (const c of chunks) {
    if (c.t0 == null || NOT_WORDS.test(c.text) || /[\[\]()*♪]/.test(c.text)) continue;
    const t = Math.max(0, c.t0), end = Math.min(duration, c.t1 ?? c.t0 + 0.3);
    if (end - t < 0.04 || end - t > 2.5) continue;
    out.push({ text: c.text, t, dur: end - t });
  }
  return out;
}

export function createWords(onStatus) {
  const api = { ready: false, failed: false };
  let worker = null, nextId = 1;
  const pending = new Map();
  api.start = () => {
    if (worker) return;
    worker = new Worker(new URL('./words-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.status) onStatus(data.status);
      else if (data.ready) { api.ready = true; onStatus('ready'); }
      else if (data.failed) { api.failed = true; onStatus('could not load: ' + data.failed); for (const p of pending.values()) p.resolve([]); pending.clear(); }
      else if (pending.has(data.id)) { const p = pending.get(data.id); pending.delete(data.id); p.resolve(data.error ? [] : cleanWords(data.result, p.duration)); }
    };
    worker.onerror = (e) => { api.failed = true; onStatus('could not load: ' + (e.message || 'worker error')); for (const p of pending.values()) p.resolve([]); pending.clear(); };
    worker.postMessage({ init: true, english: /^en\b/i.test(navigator.language || 'en') });
    onStatus('starting');
  };
  // Resolves, in its own time, with the words in the recording (maybe none).
  api.transcribe = async (samples, sr) => {
    if (!worker || api.failed) return [];
    const audio = await to16k(samples, sr);
    if (api.failed) return [];
    return new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, { resolve, duration: samples.length / sr });
      worker.postMessage({ id, audio }, [audio.buffer]);
    });
  };
  return api;
}
