// Words -> the same 0..1 "feel" space that analysis.js puts phrases into.
// This is the hand-made stand-in for a learned shared embedding: edit freely.
// Axes: energy, speed, bright, rough, height, range, length.

const L = 0.12, ML = 0.3, MH = 0.7, H = 0.88;

export const LEXICON = {
  // direct axis words
  loud: { energy: H }, quiet: { energy: L }, soft: { energy: L, rough: ML }, strong: { energy: H },
  fast: { speed: H }, quick: { speed: H }, busy: { speed: H }, slow: { speed: L }, sparse: { speed: L },
  bright: { bright: H }, dark: { bright: L }, dull: { bright: L, energy: ML },
  rough: { rough: H }, noisy: { rough: H }, harsh: { rough: H, bright: H, energy: MH }, scratchy: { rough: H },
  smooth: { rough: L }, clean: { rough: L }, pure: { rough: L },
  high: { height: H }, low: { height: L }, deep: { height: L, bright: L },
  long: { length: H }, short: { length: L }, tiny: { length: L, energy: L, height: MH }, little: { length: L, energy: ML },
  small: { length: L, energy: ML }, big: { energy: H, length: MH, height: ML }, huge: { energy: H, length: H, height: L },

  // feelings and characters
  happy: { bright: MH, speed: MH, energy: MH, height: MH },
  joyful: { bright: H, speed: MH, energy: MH, height: MH },
  cheerful: { bright: MH, speed: MH, height: MH },
  sad: { bright: L, speed: L, energy: ML, height: ML },
  gloomy: { bright: L, speed: L, height: L },
  playful: { speed: H, range: H, bright: MH, length: ML },
  silly: { speed: MH, range: H, rough: MH },
  funny: { speed: MH, range: H },
  serious: { speed: ML, range: L, height: ML, bright: ML },
  calm: { energy: L, speed: L, rough: L, range: ML },
  peaceful: { energy: L, speed: L, rough: L },
  gentle: { energy: L, rough: L, speed: ML },
  sweet: { rough: L, bright: MH, energy: ML, height: MH },
  sleepy: { energy: L, speed: L, bright: L, length: MH },
  tired: { energy: L, speed: L, bright: ML },
  angry: { energy: H, rough: H, speed: MH },
  mad: { energy: H, rough: H, speed: MH },
  wild: { energy: H, speed: H, range: H, rough: MH },
  crazy: { speed: H, range: H, rough: MH, energy: MH },
  excited: { energy: H, speed: H, bright: MH, height: MH },
  nervous: { speed: H, energy: ML, length: ML, range: ML },
  scary: { bright: L, height: L, rough: MH, speed: ML },
  spooky: { bright: L, height: L, speed: L, range: MH },
  strange: { rough: MH, range: H },
  weird: { rough: MH, range: H },
  simple: { speed: L, range: L, rough: L },
  complicated: { speed: H, range: H, length: MH },
  heavy: { energy: H, height: L, bright: L, speed: ML },
  light: { energy: ML, height: MH, bright: MH, rough: L },
  warm: { bright: ML, rough: L, height: ML },
  cold: { bright: H, rough: ML, speed: L },
  bold: { energy: H, range: MH },
  shy: { energy: L, length: L, range: L },
};

const NEGATORS = new Set(['not', 'opposite', 'never', 'less', 'un']);
const STOP = new Set('a an the and or of to in on it is are was be i you me my we that this something some play like with for so very really just do can'.split(' '));

export const words = (text) => (text || '').toLowerCase().replace(/[^a-z' ]/g, ' ').split(/\s+/).filter(Boolean);
export const contentWords = (text) => words(text).filter((w) => !STOP.has(w) && w.length > 2);

// Average the lexicon entries found in a piece of text. Returns a partial
// vector (only the axes the words say something about), or null.
export function textToVec(text) {
  const sum = {}, cnt = {};
  let negate = false, found = [];
  for (const w of words(text)) {
    if (NEGATORS.has(w)) { negate = true; continue; }
    const e = LEXICON[w] || LEXICON[w.replace(/(ly|er|est)$/, '')];
    if (!e) continue;
    found.push(negate ? `not ${w}` : w);
    for (const [axis, v] of Object.entries(e)) {
      sum[axis] = (sum[axis] || 0) + (negate ? 1 - v : v);
      cnt[axis] = (cnt[axis] || 0) + 1;
    }
    negate = false;
  }
  if (!found.length) return null;
  const vec = {};
  for (const axis in sum) vec[axis] = sum[axis] / cnt[axis];
  return { vec, found };
}

// Descriptor words offered to the CLAP model: each phrase is tagged with the
// ones it matches most strongly compared with the rest of the bank.
export const FEEL_WORDS = ['playful', 'happy', 'sad', 'calm', 'angry', 'gentle', 'wild', 'sleepy', 'scary', 'silly',
  'serious', 'nervous', 'sweet', 'harsh', 'strange', 'funny', 'spooky', 'excited', 'bold', 'shy',
  'questioning', 'insistent', 'hesitant', 'triumphant'];
export const NEGATORS_RE = /\b(not|opposite of|the opposite of|opposite|never|nothing|anything but)\b/g;
