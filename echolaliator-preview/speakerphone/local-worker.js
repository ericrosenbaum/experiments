// Runs a small language model on this device, off the main thread. It is
// given what the person said and the functions in tools.js, and answers with
// function calls as text; local.js reads them.
import { AutoModelForCausalLM, AutoTokenizer, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
env.allowLocalModels = false;

let tokenizer = null, model = null;
onmessage = async ({ data }) => {
  if (data.load) {
    const got = {};
    const progress_callback = (p) => {
      if (p.status !== 'progress' || !p.total) return;
      got[p.file] = [p.loaded, p.total];
      const [l, t] = Object.values(got).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
      if (t > 2e6) postMessage({ status: `downloading ${Math.round(l / 1e6)} of ${Math.round(t / 1e6)} MB` });
    };
    try {
      const { repo, device, dtype } = data.load;
      tokenizer = await AutoTokenizer.from_pretrained(repo, { progress_callback });
      model = await AutoModelForCausalLM.from_pretrained(repo, { device, dtype, progress_callback });
      postMessage({ ready: true });
    } catch (e) { postMessage({ failed: String((e && e.message) || e) }); }
    return;
  }
  try {
    const inputs = tokenizer.apply_chat_template(data.messages, { tools: data.tools, tokenize: true, add_generation_prompt: true, return_dict: true });
    const out = await model.generate({ ...inputs, max_new_tokens: 96, do_sample: false });
    postMessage({ id: data.id, text: tokenizer.decode(out.slice(0, [inputs.input_ids.dims[1], null]), { skip_special_tokens: false }) });
  } catch (e) { postMessage({ id: data.id, error: String((e && e.message) || e) }); }
};
