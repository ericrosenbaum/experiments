// Main-thread side of the speech recogniser (English only). Recordings queue up and are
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
      else if (pending.has(data.id)) { const p = pending.get(data.id); pending.delete(data.id); p.resolve(data.error ? [] : data.result); }
    };
    worker.onerror = (e) => { api.failed = true; onStatus('could not load: ' + (e.message || 'worker error')); for (const p of pending.values()) p.resolve([]); pending.clear(); };
    worker.postMessage({ init: true });
    onStatus('starting');
  };
  // Resolves, in its own time, with the words in the recording and where each
  // one is: [{ text, t0, t1, score }] (maybe none).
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
