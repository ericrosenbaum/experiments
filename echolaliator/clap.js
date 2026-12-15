// Main-thread side of the CLAP worker: embedAudio / embedText return unit
// vectors, so the dot product of any two is their cosine similarity.
export const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

async function to48k(samples, sr) {
  if (sr === 48000) return samples;
  const off = new OfflineAudioContext(1, Math.ceil((samples.length * 48000) / sr), 48000);
  const buf = off.createBuffer(1, samples.length, sr);
  buf.copyToChannel(samples, 0);
  const src = off.createBufferSource();
  src.buffer = buf; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);
}

export function createClap(onStatus) {
  const worker = new Worker(new URL('./clap-worker.js', import.meta.url), { type: 'module' });
  const pending = new Map();
  let nextId = 1;
  const api = { ready: false, failed: false };
  api.whenReady = new Promise((resolve) => {
    worker.onmessage = ({ data }) => {
      if (data.status) onStatus(data.status);
      else if (data.ready) { api.ready = true; onStatus('ready'); resolve(true); }
      else if (data.failed) { api.failed = true; onStatus('could not load: ' + data.failed); resolve(false); }
      else if (pending.has(data.id)) {
        const { resolve: ok, reject } = pending.get(data.id);
        pending.delete(data.id);
        data.error ? reject(new Error(data.error)) : ok(data.result);
      }
    };
    worker.onerror = (e) => { api.failed = true; onStatus('could not load: ' + (e.message || 'worker error')); resolve(false); };
  });
  const call = (msg) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, ...msg });
  });
  api.embedAudio = async (samples, sr) => call({ audio: await to48k(samples, sr) });
  api.embedText = (texts) => call({ texts });
  onStatus('loading…');
  return api;
}
