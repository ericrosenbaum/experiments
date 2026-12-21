// Runs a small speech recogniser (Whisper) off the main thread. It is given
// each recording after the answer has already been played, and sends back the
// words with their times, to be used in later answers.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

env.allowLocalModels = false;
let english = true, loading = null;

const got = {};
const progress = (p) => {
  if (p.status !== 'progress' || !p.total) return;
  got[p.file] = [p.loaded, p.total];
  const [l, t] = Object.values(got).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
  if (t > 2e6) postMessage({ status: `downloading ${Math.round(l / 1e6)} of ${Math.round(t / 1e6)} MB` });
};
function load() {
  const model = english ? 'onnx-community/whisper-tiny.en_timestamped' : 'onnx-community/whisper-tiny_timestamped';
  loading = pipeline('automatic-speech-recognition', model, { dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' }, progress_callback: progress });
  loading.then(() => postMessage({ ready: true }), (e) => postMessage({ failed: String((e && e.message) || e) }));
}

onmessage = async ({ data }) => {
  if (data.init) { english = data.english; load(); return; }
  try {
    const asr = await loading;
    // expects mono 16 kHz samples
    const out = await asr(data.audio, { return_timestamps: 'word', chunk_length_s: 30 });
    postMessage({ id: data.id, result: (out.chunks || []).map((c) => ({ text: c.text.trim(), t0: c.timestamp[0], t1: c.timestamp[1] })) });
  } catch (e) {
    postMessage({ id: data.id, error: String((e && e.message) || e) });
  }
};
