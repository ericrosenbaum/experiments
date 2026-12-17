// The small on-device models cannot write a whole patch (see patch.js), but
// they can call simple functions. These are the functions, and the code that
// turns a list of calls into a patch: the calls edit a few settings, and the
// settings are compiled into steps.
const fn = (name, description, properties = {}) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required: Object.keys(properties) } } });

const WHICH = ['newest', 'everything', 'highest', 'lowest', 'loudest', 'quietest', 'longest', 'shortest', 'random'];
const EFFECTS = ['reverse', 'reverb', 'echo', 'distortion', 'lowpass', 'highpass', 'chorus', 'tremolo', 'vibrato', 'bitcrush', 'robot', 'stutter', 'tape_stop'];
const ORDERS = ['shuffled', 'backwards', 'sorted_by_pitch', 'same'];
const CHORDS = ['major', 'minor', 'major7', 'minor7', 'dom7', 'dim', 'sus4', 'power'];
const SHAPES = ['up', 'down', 'up_and_down', 'random'];

export const TOOLS = [
  fn('choose_sounds', 'Choose which of the recorded sounds are played back.', { which: { type: 'string', enum: WHICH, description: 'Which sounds to play.' } }),
  fn('add_effect', 'Add an audio effect to the playback.', { effect: { type: 'string', enum: EFFECTS, description: 'The effect. reverse plays backwards. echo is a delay. lowpass makes it muffled, highpass makes it thin. robot is ring modulation.' } }),
  fn('remove_effect', 'Take away an audio effect that was added before.', { effect: { type: 'string', description: 'The effect to remove, or "all".' } }),
  fn('change_pitch', 'Make the playback higher or lower in pitch.', { semitones: { type: 'number', description: 'Semitones up (positive) or down (negative). An octave is 12, a fifth is 7.' } }),
  fn('change_speed', 'Make the playback faster or slower.', { factor: { type: 'number', description: '2 is twice as fast, 0.5 is half speed.' } }),
  fn('chop_up', 'Cut the sounds into small pieces and rearrange them.', { order: { type: 'string', enum: ORDERS, description: 'How to order the pieces.' } }),
  fn('make_chord', 'Play the sound as a chord, stacking copies at different pitches.', { quality: { type: 'string', enum: CHORDS, description: 'The kind of chord.' } }),
  fn('make_melody', 'Play the sound as a melody or arpeggio, repeating it at different pitches.', { shape: { type: 'string', enum: SHAPES, description: 'The direction of the notes.' } }),
  fn('make_beat', 'Turn the sounds into a rhythmic drum pattern or loop.', { bpm: { type: 'number', description: 'Tempo in beats per minute, e.g. 120.' } }),
  fn('set_answer_length', 'Set the longest that an answer may be.', { seconds: { type: 'number', description: 'Maximum length in seconds.' } }),
  fn('reset', 'Go back to normal: plain playback with no effects.'),
  fn('undo', 'Undo the last change and go back to how it was before.'),
];
const NAMES = TOOLS.map((t) => t.function.name);
const OWN = { choose_sounds: WHICH, add_effect: EFFECTS, chop_up: ORDERS, make_chord: CHORDS, make_melody: SHAPES }; // the words each function takes

export const START = { which: 'newest', effects: [], pitch: 0, speed: 1, chop: null, shape: null, max: 8 };

// Intervals the small models reliably get wrong when asked for by name.
const INTERVALS = [[/two octaves/, 24], [/octave/, 12], [/major seventh/, 11], [/minor seventh|seventh/, 10], [/major sixth|sixth/, 9], [/tritone/, 6], [/fifth/, 7], [/fourth/, 5],
  [/minor third/, 3], [/major third|third/, 4], [/whole (tone|step)|a tone\b/, 2], [/semitone|half step/, 1]];
const DOWN = /\b(down|lower|drop|below|deeper|flat)\b/;

// Apply the calls a model made ([{ name, args }]) to the settings. `said` is
// what the person said, used to repair the slips these models make. Returns
// { settings } or { undo: true } or null if nothing usable was called.
export function applyCalls(settings, calls, said = '') {
  const s = { ...settings, effects: [...settings.effects] }, text = said.toLowerCase();
  let changed = false, undo = false;
  const has = (x) => (changed = true, x);
  for (const call of calls) {
    const vals = Object.values(call.args || {}), word = vals.find((v) => typeof v === 'string'), number = vals.find((v) => typeof v === 'number' && Number.isFinite(v));
    const w = word ? word.toLowerCase().replace(/[\s-]+/g, '_') : '';
    let name = NAMES.includes(call.name) ? call.name : null;
    // A known word in the wrong function (choose_sounds(which="reverb")) or
    // in a made-up one (make_effect(...)) still says what was meant.
    if (name !== 'remove_effect' && !(OWN[name] || []).includes(w)) {
      if (EFFECTS.includes(w)) name = 'add_effect';
      else if (WHICH.includes(w)) name = 'choose_sounds';
      else if (CHORDS.includes(w)) name = 'make_chord';
    }
    if (name === 'choose_sounds' && WHICH.includes(w)) s.which = has(w);
    else if (name === 'add_effect' && EFFECTS.includes(w)) { if (!s.effects.includes(w)) s.effects.push(w); has(); }
    else if (name === 'remove_effect') { s.effects = w === 'all' || !EFFECTS.includes(w) ? [] : s.effects.filter((e) => e !== w); has(); }
    else if (name === 'change_pitch') {
      const named = INTERVALS.find(([re]) => re.test(text));
      let st = named ? named[1] * (DOWN.test(text) ? -1 : 1) : number;
      if (st == null) st = DOWN.test(text) ? -5 : 5;
      s.pitch = has(Math.max(-24, Math.min(24, s.pitch + st)));
    } else if (name === 'change_speed') {
      let f = number > 0 ? number : 1.5;
      if (/\b(fast|faster|quick|quicker|speed (it )?up|double)\b/.test(text) && f < 1) f = 1 / f; // "faster" answered with 0.5
      if (/\b(slow|slower|half)\b/.test(text) && f > 1) f = 1 / f;
      s.speed = has(Math.max(0.2, Math.min(5, s.speed * f)));
    } else if (name === 'chop_up') s.chop = has(ORDERS.includes(w) ? w : 'shuffled');
    else if (name === 'make_chord') s.shape = has({ type: 'chord', quality: CHORDS.includes(w) ? w : 'major' });
    else if (name === 'make_melody') s.shape = has({ type: 'melody', shape: SHAPES.includes(w) ? w : 'up' });
    else if (name === 'make_beat') s.shape = has({ type: 'beat', bpm: number >= 40 && number <= 300 ? number : 110 });
    else if (name === 'set_answer_length' && number > 0) s.max = has(Math.max(0.5, Math.min(30, number)));
    else if (name === 'reset') return { settings: { ...START, effects: [], max: s.max } };
    else if (name === 'undo') undo = true;
  }
  return changed ? { settings: s } : undo ? { undo: true } : null;
}

const PICKS = { newest: { by: 'recent' }, everything: { by: 'recent', n: 999 }, highest: { from: 'notes', by: 'pitch', order: 'high' }, lowest: { from: 'notes', by: 'pitch', order: 'low' },
  loudest: { by: 'loudness', order: 'high' }, quietest: { by: 'loudness', order: 'low' }, longest: { by: 'length', order: 'high' }, shortest: { by: 'length', order: 'low' }, random: { by: 'random' } };
const ARPS = { up: [0, 4, 7, 12, 16, 19, 24], down: [24, 19, 16, 12, 7, 4, 0], up_and_down: [0, 4, 7, 12, 16, 12, 7, 4, 0] };
const FX = {
  distortion: { op: 'distort', drive: 12 }, lowpass: { op: 'filter', type: 'lowpass', freq: 600, q: 1.2 }, highpass: { op: 'filter', type: 'highpass', freq: 2200 }, bitcrush: { op: 'bitcrush', bits: 5, downsample: 6 },
  robot: { op: 'ringmod', freq: 70 }, chorus: { op: 'chorus', mix: 0.6 }, tremolo: { op: 'tremolo', rate: 7, depth: 0.9 }, vibrato: { op: 'vibrato', rate: 5.5, depth: 0.7 },
  echo: { op: 'delay', time: 0.3, feedback: 0.5, mix: 0.5 }, reverb: { op: 'reverb', decay: 3, mix: 0.4 },
};

// The settings as a patch.
export function compile(s) {
  const steps = [{ op: 'pick', ...PICKS[s.which] }], fx = (e) => s.effects.includes(e);
  if (s.chop) {
    steps.push({ op: 'chop', seconds: 0.09, jitter: 0.3 });
    if (s.chop === 'shuffled') steps.push({ op: 'shuffle' });
    if (s.chop === 'backwards') steps.push({ op: 'flip' });
    if (s.chop === 'sorted_by_pitch') steps.push({ op: 'sort', by: 'brightness', order: 'low' });
    steps.push({ op: 'take', n: 70 }, { op: 'join', crossfade: 0.005 });
  } else steps.push({ op: 'join' });
  if (s.shape && s.shape.type === 'beat') steps.push({ op: 'chop', parts: 4 }, { op: 'pattern', steps: ['X..x..x.X..x.x..', '....X..o....X...', 'x.x.x.xxx.x.x.xo'], bpm: s.shape.bpm, loops: 2, length: 0.3 });
  if (fx('reverse')) steps.push({ op: 'reverse' });
  if (fx('stutter')) steps.push({ op: 'stutter', size: 0.09, repeats: 8 });
  if (s.speed !== 1) steps.push({ op: 'stretch', factor: +(1 / s.speed).toFixed(3) });
  if (s.pitch) steps.push({ op: 'pitch', semitones: s.pitch });
  if (s.shape && s.shape.type === 'chord') steps.push({ op: 'chord', quality: s.shape.quality, strum: 0.02 });
  if (s.shape && s.shape.type === 'melody') steps.push({ op: 'melody', step: 0.17, notes: ARPS[s.shape.shape] || Array.from({ length: 8 }, () => ({ choose: [0, 2, 4, 7, 9, 12, 14, 16] })) });
  if (fx('tape_stop')) steps.push({ op: 'glide', from: 0, to: -24 });
  for (const e of Object.keys(FX)) if (fx(e)) steps.push(FX[e]); // tone first, then echo, then the room
  return { max_seconds: s.max, steps };
}

const WHICH_WORDS = { newest: 'Your newest sound', everything: 'Everything', highest: 'Your highest note', lowest: 'Your lowest note', loudest: 'Your loudest sound', quietest: 'Your quietest sound',
  longest: 'Your longest sound', shortest: 'Your shortest sound', random: 'A random sound' };
const FX_WORDS = { reverse: 'backwards', reverb: 'reverb', echo: 'echo', distortion: 'distorted', lowpass: 'muffled', highpass: 'thin', chorus: 'chorus', tremolo: 'tremolo', vibrato: 'vibrato', bitcrush: 'crushed',
  robot: 'robot', stutter: 'stuttering', tape_stop: 'tape stop' };
export function summarize(s) {
  const parts = [WHICH_WORDS[s.which]];
  if (s.chop) parts.push(`chopped up (${s.chop.replace(/_/g, ' ')})`);
  if (s.shape) parts.push(s.shape.type === 'chord' ? `as a ${s.shape.quality} chord` : s.shape.type === 'melody' ? `as a melody (${s.shape.shape.replace(/_/g, ' ')})` : `as a beat at ${Math.round(s.shape.bpm)}`);
  if (s.pitch) parts.push(`${Math.abs(s.pitch)} semitone${Math.abs(s.pitch) === 1 ? '' : 's'} ${s.pitch > 0 ? 'up' : 'down'}`);
  if (s.speed !== 1) parts.push(s.speed > 1 ? `${+s.speed.toFixed(2)}× faster` : `${+(1 / s.speed).toFixed(2)}× slower`);
  parts.push(...s.effects.map((e) => FX_WORDS[e]));
  return parts.length === 1 ? parts[0] + ', as it was' : parts.join(', ');
}
