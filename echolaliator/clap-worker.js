// Runs the CLAP model (sound and text in one embedding space) off the main
// thread, so audio capture and the UI never wait for it.
import { AutoTokenizer, AutoProcessor, ClapTextModelWithProjection, ClapAudioModelWithProjection, env }
  from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

const MODEL = 'Xenova/clap-htsat-unfused';
env.allowLocalModels = false;

const got = {};
const progress = (p) => {
  if (p.status !== 'progress' || !p.total) return;
  got[p.file] = [p.loaded, p.total];
  const [l, t] = Object.values(got).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
  if (t > 2e6) postMessage({ status: `downloading model ${Math.round(l / 1e6)} / ${Math.round(t / 1e6)} MB` });
};
const opt = { dtype: 'q8', progress_callback: progress };
const loading = Promise.all([
  AutoTokenizer.from_pretrained(MODEL, opt),
  AutoProcessor.from_pretrained(MODEL, opt),
  ClapTextModelWithProjection.from_pretrained(MODEL, opt),
  ClapAudioModelWithProjection.from_pretrained(MODEL, opt),
]);
loading.then(() => postMessage({ ready: true }), (e) => postMessage({ failed: String(e && e.message || e) }));

const unit = (v) => {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return Float32Array.from(v, (x) => x / n);
};

onmessage = async ({ data }) => {
  try {
    const [tokenizer, processor, textModel, audioModel] = await loading;
    let result;
    if (data.audio) {
      // expects mono 48 kHz samples
      const { audio_embeds } = await audioModel(await processor(data.audio));
      result = unit(audio_embeds.data);
    } else {
      const { text_embeds } = await textModel(tokenizer(data.texts, { padding: true, truncation: true }));
      const dim = text_embeds.dims[1];
      result = data.texts.map((_, i) => unit(text_embeds.data.subarray(i * dim, (i + 1) * dim)));
    }
    postMessage({ id: data.id, result });
  } catch (e) {
    postMessage({ id: data.id, error: String(e && e.message || e) });
  }
};
