// Signal-processing building blocks. Every function takes a Float32Array of
// mono samples (and the sample rate where it matters) and returns a new one.
// Nothing here touches the Web Audio API, so it all runs the same in a test.
const TAU = 2 * Math.PI;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const at = (x, i) => { // linear interpolation, silence outside
  const k = Math.floor(i), f = i - k;
  return (x[k] || 0) * (1 - f) + (x[k + 1] || 0) * f;
};

export const reverse = (x) => Float32Array.from(x).reverse();

// Play faster or slower: pitch and length change together.
export function resample(x, rate) {
  const n = Math.max(1, Math.round(x.length / rate)), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = at(x, i * rate);
  return out;
}

// Longer or shorter without changing pitch: overlapping 50 ms grains, each
// nudged to where it lines up best with the one before (WSOLA).
export function stretch(x, sr, factor) {
  if (Math.abs(factor - 1) < 0.01 || x.length < sr * 0.06) return x.slice();
  const W = Math.round(sr * 0.05) & ~1, H = W / 2, Ha = H / factor, tol = Math.round(sr * 0.008);
  const n = Math.max(1, Math.round(x.length * factor)), out = new Float32Array(n + W);
  let last = 0;
  for (let k = 0; k * H < n; k++) {
    let a = Math.round(k * Ha);
    if (k > 0) {
      const want = last + H; // where the previous grain would carry on
      let best = -Infinity, bestD = 0;
      for (let d = -tol; d <= tol; d += 4) {
        if (a + d < 0) continue;
        let c = 0;
        for (let j = 0; j < H; j += 4) c += (x[want + j] || 0) * (x[a + d + j] || 0);
        if (c > best) { best = c; bestD = d; }
      }
      a += bestD;
    }
    for (let j = 0; j < W; j++) out[k * H + j] += (x[a + j] || 0) * (0.5 - 0.5 * Math.cos((TAU * j) / W));
    last = a;
  }
  return out.subarray(0, n).slice();
}

// Higher or lower without changing length.
export const pitchShift = (x, sr, semitones) => {
  const r = 2 ** (semitones / 12);
  const y = resample(stretch(x, sr, r), r);
  return y.length === x.length ? y : fit(y, x.length);
};
const fit = (x, n) => { const o = new Float32Array(n); o.set(x.subarray(0, Math.min(n, x.length))); return o; };

// Pitch slides from one offset to another across the clip (both in semitones).
export function glide(x, from, to) {
  const out = [];
  let pos = 0;
  const n = x.length;
  while (pos < n - 1 && out.length < n * 8) {
    out.push(at(x, pos));
    pos += 2 ** ((from + (to - from) * (pos / n)) / 12);
  }
  return Float32Array.from(out);
}

// Two-pole filter. With `freqTo` the cutoff sweeps across the clip.
export function filter(x, sr, type, freq, q = 1, freqTo = null) {
  const out = new Float32Array(x.length);
  let b0, b1, b2, a1, a2, x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const set = (f) => {
    const w = (TAU * clamp(f, 20, sr * 0.45)) / sr, cs = Math.cos(w), al = Math.sin(w) / (2 * clamp(q, 0.1, 30));
    const a0 = 1 + al;
    if (type === 'highpass') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; }
    else if (type === 'bandpass') { b0 = al; b1 = 0; b2 = -al; }
    else if (type === 'notch') { b0 = 1; b1 = -2 * cs; b2 = 1; }
    else { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = b0; }
    b0 /= a0; b1 /= a0; b2 /= a0; a1 = (-2 * cs) / a0; a2 = (1 - al) / a0;
  };
  set(freq);
  for (let i = 0; i < x.length; i++) {
    if (freqTo != null && i % 64 === 0) set(freq * (freqTo / freq) ** (i / x.length));
    const y = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = Math.abs(y) < 1e-20 ? 0 : y;
    out[i] = y1;
  }
  return out;
}

// Echoes. The clip gets longer by the tail.
export function delay(x, sr, time, feedback, mix) {
  const d = Math.max(1, Math.round(time * sr)), fb = clamp(feedback, 0, 0.95);
  const repeats = fb > 0.01 ? Math.min(40, Math.ceil(Math.log(0.02) / Math.log(fb))) : 1;
  const tail = Math.min(sr * 6, d * repeats), out = new Float32Array(x.length + tail), wet = new Float32Array(out.length);
  for (let i = d; i < out.length; i++) wet[i] = (x[i - d] || 0) + fb * wet[i - d];
  for (let i = 0; i < out.length; i++) out[i] = (x[i] || 0) * (1 - mix * 0.5) + wet[i] * mix;
  return out;
}

// A room: four damped combs into two allpasses. `decay` is the tail in seconds.
export function reverb(x, sr, decay, mix) {
  decay = clamp(decay, 0.1, 8);
  const tail = Math.round(Math.min(decay, 6) * sr), n = x.length + tail, wet = new Float32Array(n);
  for (const base of [1557, 1617, 1491, 1422, 1277, 1356]) {
    const d = Math.round((base * sr) / 44100), g = 10 ** ((-3 * d) / (decay * sr)), buf = new Float32Array(d);
    let lp = 0, k = 0;
    for (let i = 0; i < n; i++) {
      const y = buf[k];
      lp = y * 0.75 + lp * 0.25;
      buf[k] = (x[i] || 0) + lp * g;
      wet[i] += y * 0.18;
      if (++k === d) k = 0;
    }
  }
  for (const base of [225, 556, 341]) {
    const d = Math.round((base * sr) / 44100), buf = new Float32Array(d);
    let k = 0;
    for (let i = 0; i < n; i++) {
      const b = buf[k], v = wet[i] + b * 0.5;
      buf[k] = v;
      wet[i] = b - v * 0.5;
      if (++k === d) k = 0;
    }
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (x[i] || 0) * (1 - mix) + wet[i] * mix;
  return out;
}

export function distort(x, drive) {
  const k = clamp(drive, 1, 100), norm = Math.tanh(k) || 1;
  return x.map((v) => Math.tanh(v * k) / norm * 0.8);
}
export function bitcrush(x, bits, hold) {
  const q = 2 ** (clamp(bits, 1, 16) - 1), h = Math.max(1, Math.round(hold)), out = new Float32Array(x.length);
  let v = 0;
  for (let i = 0; i < x.length; i++) { if (i % h === 0) v = Math.round(x[i] * q) / q; out[i] = v; }
  return out;
}
export const tremolo = (x, sr, rate, depth) => x.map((v, i) => v * (1 - depth * (0.5 + 0.5 * Math.sin((TAU * rate * i) / sr))));
export const ringmod = (x, sr, freq) => x.map((v, i) => v * Math.sin((TAU * freq * i) / sr));
// depth in semitones
export function vibrato(x, sr, rate, depth) {
  const amp = ((2 ** (depth / 12) - 1) * sr) / (TAU * rate), out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = at(x, i - amp * (1 + Math.sin((TAU * rate * i) / sr)));
  return out;
}
// Three detuned copies drifting against the original.
export function chorus(x, sr, rate, depthMs, mix) {
  const out = new Float32Array(x.length), base = 0.012 * sr, amp = (depthMs / 1000) * sr;
  for (let i = 0; i < x.length; i++) {
    let w = 0;
    for (let v = 0; v < 3; v++) w += at(x, i - base - amp * (1 + Math.sin((TAU * rate * (1 + v * 0.13) * i) / sr + v * 2.1)));
    out[i] = x[i] * (1 - mix * 0.5) + (w / 3) * mix;
  }
  return out;
}
// The same short piece over and over.
export function stutter(x, sr, size, repeats) {
  const n = Math.max(32, Math.min(x.length, Math.round(size * sr))), out = new Float32Array(n * repeats);
  const piece = fade(x.slice(0, n), sr, 0.002, 0.004);
  for (let r = 0; r < repeats; r++) out.set(piece, r * n);
  return out;
}

export function fade(x, sr, fadeIn = 0.003, fadeOut = 0.008) {
  const out = x.slice(), a = Math.min(out.length >> 1, Math.round(fadeIn * sr)), b = Math.min(out.length >> 1, Math.round(fadeOut * sr));
  for (let i = 0; i < a; i++) out[i] *= i / a;
  for (let i = 0; i < b; i++) out[out.length - 1 - i] *= i / b;
  return out;
}
// A percussive shape: full at the start, dying away over `decay` seconds.
export function pluck(x, sr, decay) {
  const n = Math.min(x.length, Math.round(decay * sr * 1.5)), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = x[i] * Math.exp((-4.6 * i) / (decay * sr));
  return fade(out, sr, 0.002, 0.01);
}
export const peakOf = (x) => { let m = 0; for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i])); return m; };
export const rmsOf = (x) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, x.length)); };
// A rough brightness: how often the wave crosses zero, per second.
export const crossings = (x, sr) => { let c = 0; for (let i = 1; i < x.length; i++) if ((x[i] >= 0) !== (x[i - 1] >= 0)) c++; return (c * sr) / Math.max(1, x.length); };
export function normalize(x, peak = 0.9) {
  const m = peakOf(x);
  return m < 1e-5 ? x.slice() : x.map((v) => (v * peak) / m);
}

// One after another. A negative gap overlaps (crossfades) neighbours.
export function concat(list, sr, gap = 0) {
  const g = Math.round(gap * sr);
  let n = 0;
  const starts = list.map((x) => { const s = Math.max(0, n); n = s + x.length + g; return s; });
  const total = list.reduce((m, x, i) => Math.max(m, starts[i] + x.length), 0);
  const out = new Float32Array(total);
  list.forEach((x, i) => {
    const y = g < 0 ? fade(x, sr, i ? -gap : 0.002, i < list.length - 1 ? -gap : 0.004) : x;
    for (let j = 0; j < y.length; j++) out[starts[i] + j] += y[j];
  });
  return out;
}
// On top of each other, each starting at its offset (in seconds).
export function mixAt(list, sr, offsets = []) {
  const at0 = list.map((_, i) => Math.max(0, Math.round((offsets[i] || 0) * sr)));
  const out = new Float32Array(list.reduce((m, x, i) => Math.max(m, at0[i] + x.length), 0));
  list.forEach((x, i) => { for (let j = 0; j < x.length; j++) out[at0[i] + j] += x[j]; });
  return out;
}

// ---------- formulas ----------
// A per-sample expression such as "x * sin(2*pi*3*t)" or "at(p*p)".
// Only numbers, the names below and arithmetic get through, so the text can
// be compiled without being able to reach anything else.
const FN = { sin: Math.sin, cos: Math.cos, tan: Math.tan, tanh: Math.tanh, abs: Math.abs, min: Math.min, max: Math.max, pow: Math.pow, sqrt: (v) => Math.sqrt(Math.abs(v)),
  exp: Math.exp, log: (v) => Math.log(Math.abs(v) + 1e-9), floor: Math.floor, round: Math.round, sign: Math.sign, rand: Math.random,
  clip: (v, lo = -1, hi = 1) => clamp(v, lo, hi), fold: (v) => Math.abs(((v + 1) % 4 + 4) % 4 - 2) - 1, step: (v) => (v > 0 ? 1 : 0),
  saw: (v) => 2 * (v - Math.floor(v + 0.5)), square: (v) => (v - Math.floor(v) < 0.5 ? 1 : -1), tri: (v) => 4 * Math.abs(v - Math.floor(v + 0.5)) - 1 };
const VARS = ['x', 't', 'p', 'i', 'sr', 'prev', 'len', 'pi'];
export function compileFormula(text) {
  const src = String(text).slice(0, 300), tokens = [];
  const re = /\s*(?:(\d+\.?\d*(?:e-?\d+)?|\.\d+)|([a-z_][a-z0-9_]*)|(\*\*|<=|>=|==|!=|&&|\|\||[-+*/%()<>?:,]))/gy;
  let pos = 0, m;
  while (pos < src.length && (m = re.exec(src))) {
    pos = re.lastIndex;
    if (m[1]) tokens.push(m[1]);
    else if (m[2]) {
      if (m[2] === 'at') tokens.push('at');
      else if (m[2] in FN) tokens.push('F.' + m[2]);
      else if (VARS.includes(m[2])) tokens.push(m[2]);
      else throw new Error(`formula: unknown name "${m[2]}"`);
    } else tokens.push(m[3]);
  }
  if (src.slice(pos).trim()) throw new Error(`formula: cannot read "${src.slice(pos).trim().slice(0, 12)}"`);
  let fn;
  try { fn = new Function('F', 'at', 'x', 't', 'p', 'i', 'sr', 'prev', 'len', 'pi', '"use strict"; return (' + tokens.join(' ') + ');'); }
  catch { throw new Error('formula: not a valid expression'); }
  return fn;
}
// x: this sample, t: seconds, p: position 0..1, i: index, len: seconds long,
// prev: the previous output, at(q): the input at position q (0..1).
export function formula(x, sr, text) {
  const fn = compileFormula(text), n = x.length, out = new Float32Array(n), read = (q) => at(x, clamp(q, 0, 1) * (n - 1));
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const v = +fn(FN, read, x[i], i / sr, i / n, i, sr, prev, n / sr, Math.PI);
    prev = out[i] = Number.isFinite(v) ? clamp(v, -4, 4) : 0;
  }
  return out;
}
