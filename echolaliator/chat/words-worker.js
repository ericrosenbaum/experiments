// Speech, off the main thread and after the answer has gone out. Two models:
// a small recogniser (Whisper) says what the words were, and a second model
// (wav2vec2) pins each word to its place in the recording (see align.js).
// The recogniser's own word times are not used: on short recordings they are
// out by a third of a second or more, which is a whole word.
import { pipeline, AutoProcessor, AutoModelForCTC, AutoTokenizer, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
import { align, logSoftmax } from './align.js';

env.allowLocalModels = false;
const CTC = 'Xenova/wav2vec2-base-960h';
let loading = null;

const got = {};
const progress = (p) => {
  if (p.status !== 'progress' || !p.total) return;
  got[p.file] = [p.loaded, p.total];
  const [l, t] = Object.values(got).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
  if (t > 2e6) postMessage({ status: `downloading ${Math.round(l / 1e6)} of ${Math.round(t / 1e6)} MB` });
};
function load() {
  const opt = { progress_callback: progress };
  loading = Promise.all([
    pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny.en_timestamped', { dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' }, ...opt }),
    AutoProcessor.from_pretrained(CTC, opt), AutoModelForCTC.from_pretrained(CTC, { dtype: 'q8', ...opt }), AutoTokenizer.from_pretrained(CTC, opt),
  ]);
  loading.then(() => postMessage({ ready: true }), (e) => postMessage({ failed: String((e && e.message) || e) }));
}

onmessage = async ({ data }) => {
  if (data.init) { load(); return; }
  try {
    const [asr, proc, ctc, tok] = await loading;
    // expects mono 16 kHz samples
    const said = (await asr(data.audio, { chunk_length_s: 30 })).text.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').split(/\s+/).filter((w) => /[a-z]/i.test(w));
    let result = [];
    if (said.length) {
      const { logits } = await ctc(await proc(data.audio)), [, T, V] = logits.dims, vocab = tok.get_vocab();
      const id = (c) => (vocab instanceof Map ? vocab.get(c) : vocab[c]);
      const al = align({ T, V, lp: logSoftmax(logits.data, T, V), id, step: data.audio.length / 16000 / T }, said);
      if (al.every(Boolean)) result = said.map((text, i) => ({ text, ...al[i] }));
    }
    postMessage({ id: data.id, result });
  } catch (e) {
    postMessage({ id: data.id, error: String((e && e.message) || e) });
  }
};
