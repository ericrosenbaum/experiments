// Turns what the person said into a new patch (see patch.js), by asking a
// Claude model. The page has no server, so the request goes straight from the
// browser to the Anthropic API with a key the person pastes into Settings.
// Without a key, `byKeyword` understands a handful of plain words.
import { DOCS, MAX_SECONDS, DEFAULT_SECONDS } from './patch.js';

export const MODELS = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5 (understands the most)' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5 (quickest)' },
];
const SDK = 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1/+esm';

const SYSTEM = `You are the brain of a musical instrument. A person makes sounds into a microphone: claps, singing, whistling, speech, an instrument. The instrument keeps every recording in a bank and, each time the person stops, answers by playing back their own sounds, transformed. It can only ever play audio made from those recordings. It cannot speak and it never synthesises new sound sources.

How it transforms the sounds is set by a "patch". The person changes the patch by speaking. Speech recognition gives you what they said, and you decide what the patch should be now. The patch stays in force for every reply until they ask for something else.

The people using this are musicians with a working vocabulary of music theory (harmony, melody, rhythm, form) and studio production (DAW effects, sampling, tape tricks, synthesis). Take that vocabulary seriously and be precise: "a minor ninth chord", "dotted-eighth delay at 100 bpm", "a tresillo", "band-pass it around 800", "pitch it down a fifth", "granular", "half-time", "call and response". Be playful and inventive when they are loose or ask to be surprised: use {"rand":..}, {"choose":..}, "chance" and "choose" so replies differ each time.

Each turn you are given JSON: what was heard, the current patch, a few recent turns, and what the bank holds. Do exactly one of:
- call set_patch with a complete new patch, when the words are a direction about how to answer;
- call keep_patch, when they are not: singing with lyrics, talk not aimed at the instrument, a greeting, or noises the recogniser mistook for words. When unsure, keep.

Rules for set_patch:
- Changes build on the current patch unless they ask to start over. "Add reverb" keeps everything and adds a reverb step. "Actually, no reverb" removes it. "Go back" or "undo" restores the previous patch from the recent turns. "Normal", "reset", "just copy me" is {"steps":[{"op":"pick","by":"recent"}]}.
- The speech recogniser makes mistakes, especially with musical terms ("re verb", "a peggy oh", "b flat" as "be flat", "low pass" as "no pass"). Read for the likely musical meaning.
- "Everything", "all of it" means many phrases (pick n: 999), not just the newest. "That", "it", "this" usually means the newest sound, or whatever the current patch already picks.
- The words of an instruction are recorded too, and are the newest phrase, so a patch that picks by "recent" will play the instruction itself back, transformed. That is intended and is part of the fun. Only filter with kind: "sounds" if they ask not to hear their instructions or their voice.
- Keep replies short. The whole answer is cut to max_seconds (default ${DEFAULT_SECONDS}). Only change max_seconds if they ask for longer or shorter answers (limit ${MAX_SECONDS}); if a request needs more room than the limit, do what fits.
- Mind loudness: stacking layers and feedback is fine, the output is levelled, but leave out steps that do nothing.
- "summary" is shown on screen under every reply. Write it as the instrument describing what it now does, in plain words, at most twelve words, no full stop, e.g. "Everything backwards, in a big room" or "Your highest note, as a rising arpeggio".
- If they ask for something the instrument cannot do (speak, play a sound it has not heard, record longer), get as close as the building blocks allow and say what you did in the summary.

THE PATCH LANGUAGE

${DOCS}

EXAMPLES

"play me the highest sound you've got" ->
{"steps":[{"op":"pick","from":"notes","by":"pitch","order":"high","n":1}]}

"play everything backwards" ->
{"steps":[{"op":"pick","by":"recent","n":999},{"op":"reverse"}]}
(then "no, put some reverb on it") ->
{"steps":[{"op":"pick","by":"recent","n":999},{"op":"reverse"},{"op":"join"},{"op":"reverb","decay":3,"mix":0.4}]}
(then "actually chop everything up and play back tiny bits and pieces") ->
{"steps":[{"op":"pick","by":"recent","n":999},{"op":"chop","seconds":0.07,"jitter":0.5},{"op":"shuffle"},{"op":"take","n":60},{"op":"join","crossfade":0.005},{"op":"reverb","decay":3,"mix":0.4}]}

"make a chord out of stuff you've heard" ->
{"steps":[{"op":"pick","from":"notes","by":"random","pitched":true,"n":4},{"op":"vary","do":"tune","set":"note","values":["C3","G3","E4","B4"]},{"op":"stretch","seconds":2.5},{"op":"mix","stagger":0.03},{"op":"reverb","decay":2.5,"mix":0.3}]}

"turn my last sound into a beat" ->
{"steps":[{"op":"pick","from":"notes","by":"recent","n":3},{"op":"sort","by":"brightness","order":"low"},{"op":"pattern","steps":["X...x..x..x.X...","....X.......X..o","x.xxx.x.x.xxx.xo"],"bpm":110,"loops":2,"length":0.3}]}

"answer me a fifth up, in half time, with a dotted eighth delay" ->
{"steps":[{"op":"pick","by":"recent"},{"op":"pitch","semitones":7},{"op":"stretch","factor":2},{"op":"delay","bpm":120,"division":1.333,"feedback":0.45,"mix":0.4}]}

"surprise me" ->
{"steps":[{"op":"pick","from":"notes","by":"random","n":{"rand":[3,10]}},{"op":"choose","options":[[{"op":"vary","do":"speed","set":"semitones","rand":[-12,12]},{"op":"join","gap":0.03}],[{"op":"take","n":1},{"op":"melody","notes":[0,3,7,10,12,10,7,3],"step":0.11},{"op":"delay","time":0.33,"feedback":0.5}],[{"op":"reverse"},{"op":"mix","stagger":0.12},{"op":"glide","from":0,"to":-24}]]},{"op":"chance","p":0.5,"then":[{"op":"reverb","decay":{"rand":[1,5]},"mix":0.4}]}]}`;

const TOOLS = [
  { name: 'set_patch', description: 'Replace the current patch. Call this when what was heard is a direction about how the instrument should answer.',
    input_schema: { type: 'object', required: ['summary', 'patch'], properties: {
      summary: { type: 'string', description: 'What the instrument now does, in at most twelve plain words.' },
      patch: { type: 'object', required: ['steps'], properties: { max_seconds: { type: 'number' }, steps: { type: 'array', items: { type: 'object' } } } } } } },
  { name: 'keep_patch', description: 'Leave the patch as it is. Call this when what was heard is not a direction to the instrument.', input_schema: { type: 'object', properties: {} } },
];

export function createBrain() {
  let client = null, Anthropic = null, clientKey = null;
  async function ready(key) {
    if (!Anthropic) Anthropic = (await import(SDK)).default;
    if (key !== clientKey) { client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 20000 }); clientKey = key; }
    return client;
  }
  const explain = (err) => {
    if (!Anthropic) return 'Could not load the Anthropic library. Is this device online?';
    if (err instanceof Anthropic.AuthenticationError) return 'Anthropic did not accept the API key. Check it in Settings.';
    if (err instanceof Anthropic.PermissionDeniedError) return 'That API key is not allowed to use this model.';
    if (err instanceof Anthropic.RateLimitError) return 'Too many requests for now. Carrying on as before.';
    if (err instanceof Anthropic.APIConnectionError) return 'Could not reach Anthropic. Carrying on as before.';
    if (err instanceof Anthropic.APIError) return `Anthropic answered with an error (${err.status}). Carrying on as before.`;
    return 'Something went wrong asking the model: ' + err.message;
  };

  // heard: the words. state: { patch, summary, recent, bank }. check(patch)
  // throws if the patch does not run; the model gets one chance to fix it.
  // Resolves to { patch, summary } | { keep: true } | { error }.
  async function decide({ key, model, heard, state, check, signal }) {
    let c;
    try { c = await ready(key); } catch (err) { return { error: explain(err) }; }
    const messages = [{ role: 'user', content: JSON.stringify({ heard, current_patch: state.patch, current_summary: state.summary, recent_turns: state.recent, bank: state.bank }) }];
    const opus = model === 'claude-opus-5-5';
    for (let attempt = 0; attempt < 2; attempt++) {
      let res;
      try {
        const params = {
          model, max_tokens: 6000, tools: TOOLS,
          system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
          output_config: { effort: 'low' }, // the person is waiting in mid-conversation
          messages,
        };
        // If a safety classifier declines the request, let the API pass it to another model.
        res = opus
          ? await c.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
          : await c.messages.create(params, { signal });
      } catch (err) {
        if (signal && signal.aborted) return { keep: true, aborted: true };
        return { error: explain(err) };
      }
      if (res.stop_reason === 'refusal') return { error: 'The model declined that one. Carrying on as before.' };
      const call = res.content.find((b) => b.type === 'tool_use');
      if (!call || call.name !== 'set_patch') return { keep: true, viaModel: true };
      const { patch, summary } = call.input || {};
      try {
        check(patch);
        return { patch, summary: String(summary || 'A new patch').slice(0, 120), viaModel: true };
      } catch (err) {
        if (attempt) return { error: 'The model wrote a patch that does not run: ' + err.message };
        messages.push({ role: 'assistant', content: res.content },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, is_error: true, content: `That patch does not run: ${err.message}. Call set_patch again with a corrected patch.` }] });
      }
    }
    return { keep: true };
  }
  return { decide };
}

// ---------- without a model ----------
// A few plain words, each adding to or replacing the current patch. Enough to
// try the thing out with no API key.
const WORDS = [
  [/\b(normal|reset|start over|just copy|plain)\b/, () => ({ steps: [{ op: 'pick', by: 'recent' }] }), 'Your newest sound, as it was'],
  [/\b(everything|all of (it|them))\b/, (p) => swapPick(p, { op: 'pick', by: 'recent', n: 999 }), 'Everything it has heard'],
  [/\bhighest\b/, (p) => swapPick(p, { op: 'pick', from: 'notes', by: 'pitch', order: 'high' }), 'Your highest note'],
  [/\blowest\b/, (p) => swapPick(p, { op: 'pick', from: 'notes', by: 'pitch', order: 'low' }), 'Your lowest note'],
  [/\brandom\b/, (p) => swapPick(p, { op: 'pick', by: 'random' }), 'A sound picked at random'],
  [/\b(backwards?|reversed?)\b/, (p) => add(p, { op: 'reverse' }), 'Backwards'],
  [/\b(reverb|echoey|cathedral|big room)\b/, (p) => add(p, { op: 'join' }, { op: 'reverb', decay: 3, mix: 0.4 }), 'With reverb'],
  [/\b(echo|delay)\b/, (p) => add(p, { op: 'join' }, { op: 'delay', time: 0.3, feedback: 0.5, mix: 0.5 }), 'With echoes'],
  [/\b(higher|up)\b/, (p) => add(p, { op: 'speed', semitones: 7 }), 'Higher'],
  [/\b(lower|down)\b/, (p) => add(p, { op: 'speed', semitones: -7 }), 'Lower'],
  [/\bfaster\b/, (p) => add(p, { op: 'stretch', factor: 0.6 }), 'Faster'],
  [/\bslower\b/, (p) => add(p, { op: 'stretch', factor: 1.7 }), 'Slower'],
  [/\b(chop|pieces|bits)\b/, (p) => add(p, { op: 'chop', seconds: 0.08, jitter: 0.5 }, { op: 'shuffle' }, { op: 'take', n: 50 }, { op: 'join', crossfade: 0.005 }), 'Chopped into tiny pieces and shuffled'],
  [/\bchord\b/, (p) => add(p, { op: 'chord', quality: 'major7', strum: 0.03 }), 'As a chord'],
  [/\b(loop|repeat)\b/, (p) => add(p, { op: 'loop', times: 4 }), 'Looped four times'],
  [/\b(distort(ed|ion)?|fuzz|dirty)\b/, (p) => add(p, { op: 'distort', drive: 12 }), 'Distorted'],
  [/\b(arpeggio|melody|tune)\b/, (p) => add(p, { op: 'take', n: 1 }, { op: 'melody', notes: [0, 4, 7, 12, 7, 4, 0], step: 0.16 }), 'As an arpeggio'],
];
const add = (p, ...steps) => ({ ...p, steps: [...p.steps, ...steps] });
const swapPick = (p, pick) => ({ ...p, steps: [pick, ...p.steps.filter((s, i) => !(i === 0 && s.op === 'pick'))] });
export const KEYWORDS = 'backwards, reverb, echo, higher, lower, faster, slower, chop, chord, loop, distort, arpeggio, highest, lowest, random, everything, normal';
export function byKeyword(heard, state) {
  const text = heard.toLowerCase();
  let patch = null;
  const said = [];
  for (const [re, fn, label] of WORDS) if (re.test(text)) { patch = fn(patch || state.patch); said.push(label); }
  return patch ? { patch, summary: said.join(', ').slice(0, 120) } : { keep: true };
}
