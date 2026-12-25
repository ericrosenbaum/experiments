// Phrase analysis: plain DSP, no dependencies. Everything here is a pure
// function of (samples, sampleRate), so it can be tested in Node.

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const lin = (x, a, b) => clamp01((x - a) / (b - a));
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
};
const quantile = (a, q) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

export const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
export const noteName = (midi) =>
  midi == null ? '–' : NOTE_NAMES[((Math.round(midi) % 12) + 12) % 12] + (Math.floor(Math.round(midi) / 12) - 1);
export const hzToMidi = (f) => 69 + 12 * Math.log2(f / 440);

// ---------- FFT (in-place radix 2) ----------
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

// ---------- pitch (YIN on a decimated signal) ----------
const PITCH_SR = 16000, YIN_W = 512, F_MIN = 70, F_MAX = 1200;

function decimate(x, sr) {
  const d = Math.max(1, Math.round(sr / PITCH_SR));
  const y = new Float32Array(Math.floor(x.length / d));
  for (let i = 0; i < y.length; i++) {
    let s = 0;
    for (let k = 0; k < d; k++) s += x[i * d + k];
    y[i] = s / d;
  }
  return { y, sr: sr / d };
}

// Returns frequency in Hz, or 0 when the frame is not clearly pitched.
function yin(y, start, sr) {
  const tauMin = Math.floor(sr / F_MAX), tauMax = Math.ceil(sr / F_MIN);
  if (start + YIN_W + tauMax > y.length) return 0;
  let energy = 0;
  for (let j = 0; j < YIN_W; j++) energy += y[start + j] * y[start + j];
  if (energy / YIN_W < 1e-6) return 0; // below about -60 dB
  const d = new Float32Array(tauMax + 1);
  let run = 0, best = -1, bestVal = Infinity;
  for (let tau = 1; tau <= tauMax; tau++) {
    let s = 0;
    for (let j = 0; j < YIN_W; j++) {
      const diff = y[start + j] - y[start + j + tau];
      s += diff * diff;
    }
    run += s;
    d[tau] = run > 0 ? (s * tau) / run : 1;
  }
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (d[tau] < 0.15) {
      while (tau + 1 <= tauMax && d[tau + 1] < d[tau]) tau++;
      best = tau; bestVal = d[tau];
      break;
    }
    if (d[tau] < bestVal) { bestVal = d[tau]; best = tau; }
  }
  if (best < 1 || bestVal > 0.25) return 0;
  let tau = best;
  if (best > 1 && best < tauMax) {
    const a = d[best - 1], b = d[best], c = d[best + 1];
    const denom = a - 2 * b + c;
    if (denom !== 0) tau = best + (a - c) / (2 * denom);
  }
  return sr / tau;
}

// One-shot pitch of the tail of a live buffer (for the visualisation).
export function detectPitch(x, sr) {
  const { y, sr: sr2 } = decimate(x, sr);
  const need = YIN_W + Math.ceil(sr2 / F_MIN) + 1;
  if (y.length < need) return 0;
  return yin(y, y.length - need, sr2);
}

function pitchTrack(x, sr) {
  const { y, sr: sr2 } = decimate(x, sr);
  const hop = Math.round(sr2 * 0.01);
  const need = YIN_W + Math.ceil(sr2 / F_MIN) + 1;
  const out = [];
  for (let s = 0; s + need <= y.length; s += hop) {
    const f = yin(y, s, sr2);
    out.push(f > 0 ? hzToMidi(f) : null);
  }
  return out; // one value per 10 ms
}

// ---------- key (Krumhansl-Kessler profiles) ----------
const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
function corr(a, b) {
  const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}
function estimateKey(midis) {
  const hist = new Array(12).fill(0);
  for (const m of midis) hist[((Math.round(m) % 12) + 12) % 12]++;
  const total = midis.length;
  if (hist.filter((h) => h / total > 0.08).length < 3) return null; // too few notes to imply a key
  let best = null;
  for (let t = 0; t < 12; t++) {
    const rot = hist.map((_, i) => hist[(i + t) % 12]);
    for (const [mode, prof] of [['major', KK_MAJ], ['minor', KK_MIN]]) {
      const r = corr(rot, prof);
      if (!best || r > best.r) best = { tonic: t, mode, r };
    }
  }
  return { ...best, name: `${NOTE_NAMES[best.tonic]} ${best.mode}` };
}

// ---------- rhythm ----------
// How well do the onsets sit on an evenly spaced grid of some period?
// R(p) = |mean of exp(2*pi*i*t/p)|: 1 when every onset is on the grid.
export function estimatePulse(onsets) {
  if (onsets.length < 4) return { period: null, bpm: null, regularity: 0 };
  let best = { period: null, r: 0 };
  for (let p = 0.2; p <= 1.0; p += 0.004) {
    let re = 0, im = 0;
    for (const t of onsets) {
      const ph = (2 * Math.PI * (t - onsets[0])) / p;
      re += Math.cos(ph); im += Math.sin(ph);
    }
    const r = Math.hypot(re, im) / onsets.length;
    if (r > best.r && r > 0.5) best = { period: p, r };
  }
  if (!best.period) return { period: null, bpm: null, regularity: 0 };
  while (best.period < 0.33) best.period *= 2; // report a beat (60-180 bpm), not the fastest subdivision
  return { period: best.period, bpm: Math.round(60 / best.period), regularity: best.r };
}

// ---------- the main entry point ----------
const N = 1024, HOP = 512;
const hann = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));

export function analyze(x, sr) {
  const duration = x.length / sr;
  let sq = 0;
  for (let i = 0; i < x.length; i++) sq += x[i] * x[i];
  const loudDb = 10 * Math.log10(sq / Math.max(1, x.length) + 1e-12);

  // spectral frames: flux (for onsets), centroid (brightness), flatness (noisiness)
  const re = new Float32Array(N), im = new Float32Array(N);
  const prev = new Float32Array(N / 2);
  const flux = [], frameE = [], flats = [], cents = [];
  let centNum = 0, flatNum = 0, wSum = 0;
  const loBin = Math.ceil((100 * N) / sr), hiBin = Math.min(N / 2 - 1, Math.floor((8000 * N) / sr));
  for (let s = 0; s + N <= x.length; s += HOP) {
    for (let i = 0; i < N; i++) { re[i] = x[s + i] * hann[i]; im[i] = 0; }
    fft(re, im);
    let f = 0, mSum = 0, fmSum = 0, logSum = 0, pSum = 0;
    for (let k = 1; k < N / 2; k++) {
      const m = Math.hypot(re[k], im[k]);
      const c = Math.log1p(100 * m);
      if (c > prev[k]) f += c - prev[k];
      prev[k] = c;
      mSum += m; fmSum += m * ((k * sr) / N);
      if (k >= loBin && k <= hiBin) { const p = m * m + 1e-12; logSum += Math.log(p); pSum += p; }
    }
    flux.push(f);
    let e = 0;
    for (let i = 0; i < N; i++) e += x[s + i] * x[s + i];
    frameE.push(e);
    const nb = hiBin - loBin + 1;
    const flat = Math.exp(logSum / nb) / (pSum / nb);
    flats.push(flat);
    cents.push(mSum ? fmSum / mSum : 0);
    centNum += fmSum; flatNum += flat * mSum; wSum += mSum; // energy-weighted
  }
  const centroid = wSum ? centNum / wSum : 0;
  const flatness = wSum ? flatNum / wSum : 0;

  // onsets: peaks of the flux curve above a local average
  const onsets = [];
  const fmax = Math.max(1e-9, ...flux.slice(1));
  for (let i = 1; i < flux.length; i++) {
    const v = flux[i] / fmax;
    let isPeak = true, sum = 0, cnt = 0;
    for (let k = Math.max(1, i - 10); k <= Math.min(flux.length - 1, i + 10); k++) {
      sum += flux[k] / fmax; cnt++;
      if (Math.abs(k - i) <= 3 && flux[k] > flux[i]) isPeak = false;
    }
    const t = (i * HOP + N / 2) / sr + 0.005;
    const rising = frameE[i] > frameE[i - 1] * 1.05; // a note ending also changes the spectrum; only count attacks
    if (isPeak && rising && v > 1.3 * (sum / cnt) + 0.08 && (!onsets.length || t - onsets[onsets.length - 1] > 0.07)) onsets.push(t);
  }
  if (!onsets.length || onsets[0] > 0.08) onsets.unshift(0); // a phrase always starts with something

  // pitch
  const track = pitchTrack(x, sr);
  const voicedMidis = track.filter((m) => m != null);
  const voiced = track.length ? voicedMidis.length / track.length : 0;
  const pitched = voicedMidis.length >= 5;
  const medPitch = pitched ? median(voicedMidis) : null;
  const startPitch = pitched ? median(voicedMidis.slice(0, 7)) : null;
  const endPitch = pitched ? median(voicedMidis.slice(-7)) : null;
  const pitchRange = pitched ? quantile(voicedMidis, 0.9) - quantile(voicedMidis, 0.1) : 0;
  const key = pitched ? estimateKey(voicedMidis) : null;

  const pulse = estimatePulse(onsets);

  // One entry per note: what its attack sounds like. Loops use these to cast
  // notes as "kick" (dark), "snare" (noisy) and "hat" (bright).
  const slices = onsets.map((t, i) => {
    const end = i + 1 < onsets.length ? onsets[i + 1] : duration;
    const f0 = Math.min(Math.max(0, frameE.length - 1), Math.floor((t * sr) / HOP));
    const f1 = Math.min(frameE.length, Math.max(f0 + 1, Math.ceil((Math.min(end, t + 0.15) * sr) / HOP)));
    let e = 0, c = 0, fl = 0;
    for (let f = f0; f < f1; f++) { e += frameE[f]; c += cents[f] * frameE[f]; fl += flats[f] * frameE[f]; }
    const ms = track.slice(Math.floor(t * 100), Math.ceil(end * 100)).filter((v) => v != null);
    return { t, dur: end - t, centroid: e ? c / e : 0, flat: e ? fl / e : 0, pitch: ms.length >= 3 ? median(ms) : null };
  });

  // Bars for drawing: loudness, pitch (or null) and noisiness over time.
  // About 18 bars per second, so a drawn phrase is as wide as it is long.
  const nb = Math.max(6, Math.min(110, Math.round(duration * 18)));
  let peak = 1e-6;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  const bars = [];
  for (let b = 0; b < nb; b++) {
    const s0 = Math.floor((b * x.length) / nb), s1 = Math.floor(((b + 1) * x.length) / nb);
    let m = 0;
    for (let i = s0; i < s1; i++) m = Math.max(m, Math.abs(x[i]));
    const t0 = Math.min(Math.max(0, track.length - 1), Math.floor((s0 / sr) * 100));
    const ms = track.slice(t0, Math.max(t0 + 1, Math.ceil((s1 / sr) * 100)));
    const v = ms.filter((q) => q != null);
    const f0 = Math.min(Math.max(0, flats.length - 1), Math.floor(s0 / HOP));
    const fs = flats.slice(f0, Math.max(f0 + 1, Math.ceil(s1 / HOP)));
    const flat = fs.length ? fs.reduce((a, q) => a + q, 0) / fs.length : 0;
    bars.push({ a: Math.sqrt(m / peak), m: v.length && v.length * 2 >= ms.length ? median(v) : null, n: flat > 0.1 });
  }


  // A small shared "feel" space, every axis 0..1. Spoken words are mapped
  // into the same space by lexicon.js, which is what lets a word and a
  // musical phrase be compared.
  const vec = {
    energy: lin(loudDb, -42, -10),
    speed: lin(onsets.length / Math.max(0.3, duration), 0.5, 7),
    bright: lin(Math.log2(Math.max(1, centroid)), Math.log2(300), Math.log2(4000)),
    rough: clamp01(0.6 * lin(flatness, 0.01, 0.35) + 0.4 * (1 - voiced)),
    height: pitched ? lin(medPitch, 40, 88) : 0.5,
    range: lin(pitchRange, 0, 17),
    length: lin(Math.log2(duration), Math.log2(0.25), Math.log2(8)),
  };

  return {
    duration, loudDb, onsets, centroid, flatness, voiced,
    medPitch, startPitch, endPitch, pitchRange, key,
    bpm: pulse.bpm, period: pulse.period, regularity: pulse.regularity,
    vec, tags: describe(vec), bars, slices, track,
    frames: { hop: HOP / sr, energy: frameE, cents, flats }, // per-frame measurements, for slicing more finely
  };
}

const AXIS_WORDS = {
  energy: ['soft', 'loud'], speed: ['sparse', 'busy'], bright: ['dark', 'bright'],
  rough: ['smooth', 'rough'], height: ['low', 'high'], range: ['level', 'leaping'], length: ['short', 'long'],
};
export function describe(vec) {
  const out = [];
  for (const [axis, [lo, hi]] of Object.entries(AXIS_WORDS)) {
    if (vec[axis] < 0.28) out.push(lo);
    else if (vec[axis] > 0.72) out.push(hi);
  }
  return out;
}

// A cheap peak envelope for drawing waveforms.
export function envelope(x, n = 60) {
  const out = new Float32Array(n), step = x.length / n;
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let j = Math.floor(i * step); j < Math.floor((i + 1) * step); j++) m = Math.max(m, Math.abs(x[j]));
    out[i] = m;
  }
  return out;
}
