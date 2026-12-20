// Turns a plan (a list of pieces of recordings, each with a place in time and
// some treatment) into one stretch of samples. Pure, so it runs in Node.
//
// An event is { x, p, at, offset, dur, gain, rate, glide, reverse, crush, soft }:
//   x        the recording's samples (p is the recording itself, for drawing)
//   at       when it starts in the answer, in seconds
//   offset   where in the recording it starts
//   dur      how long it lasts in the answer (as heard)
//   rate     playback speed; 2 ** (semitones / 12) shifts pitch
//   glide    [from, semitones]: from that fraction of the event onwards the
//            pitch slides away, reaching that many semitones by the end
//   reverse  play the piece backwards (the piece is offset .. offset + dur * rate)
//   crush    hold every sample this many samples long: a cheap, gritty sound
//   soft     true where the piece does not start with an attack: a slower fade in
export function render(events, total, sr) {
  const out = new Float32Array(Math.max(1, Math.ceil(total * sr)));
  for (const e of events) {
    const n = Math.min(out.length - Math.round(e.at * sr), Math.round(e.dur * sr));
    if (n <= 8) continue;
    const i0 = Math.round(e.at * sr), rate = e.rate || 1, gain = e.gain ?? 1, x = e.x;
    const fin = Math.min(Math.round((e.soft ? 0.012 : 0.003) * sr), n >> 1), fout = Math.min(Math.round(0.014 * sr), n >> 1);
    const g0 = e.glide ? Math.floor(e.glide[0] * n) : n, gs = e.glide ? e.glide[1] / 12 : 0;
    const span = e.dur * rate * sr; // source samples covered, before any glide
    let pos = e.offset * sr, held = 0;
    for (let i = 0; i < n; i++) {
      const r = i >= g0 ? rate * 2 ** ((gs * (i - g0)) / Math.max(1, n - g0)) : rate;
      let v = held;
      if (!e.crush || i % e.crush === 0) {
        const p = e.reverse ? e.offset * sr + span - (pos - e.offset * sr) : pos, k = Math.floor(p), f = p - k;
        v = k >= 0 && k + 1 < x.length ? x[k] * (1 - f) + x[k + 1] * f : 0;
        held = v;
      }
      pos += r;
      let w = gain;
      if (i < fin) w *= i / fin;
      if (i >= n - fout) w *= (n - 1 - i) / fout;
      out[i0 + i] += v * w;
    }
  }
  // never clip: bring the whole answer down if it would
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  if (peak > 0.95) for (let i = 0; i < out.length; i++) out[i] *= 0.95 / peak;
  return out;
}

// Bars for drawing an answer: its level, and for each bar the pitch or
// noisiness of the piece sounding there.
export function planBars(events, total, out, sr) {
  const n = Math.max(6, Math.min(110, Math.round(total * 18)));
  let peak = 1e-6;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const bars = [];
  for (let b = 0; b < n; b++) {
    const s0 = Math.floor((b * out.length) / n), s1 = Math.floor(((b + 1) * out.length) / n), t = ((b + 0.5) * total) / n;
    let m = 0;
    for (let i = s0; i < s1; i++) m = Math.max(m, Math.abs(out[i]));
    if (m < 0.02 * peak) { bars.push({ gap: true }); continue; }
    let e = null;
    for (const ev of events) if (t >= ev.at && t < ev.at + ev.dur) e = ev;
    if (!e) { bars.push({ a: Math.sqrt(m / peak), m: null, n: false }); continue; }
    // what the recording was doing at the point being played, moved by however far the pitch has been shifted
    const u = (t - e.at) / e.dur, rate = e.rate || 1, src = e.offset + (e.reverse ? 1 - u : u) * e.dur * rate;
    const semis = 12 * Math.log2(rate) + (e.glide && u > e.glide[0] ? e.glide[1] * ((u - e.glide[0]) / (1 - e.glide[0])) : 0);
    const pb = e.p && e.p.bars, k = pb ? pb[Math.max(0, Math.min(pb.length - 1, Math.floor((src / e.p.duration) * pb.length)))] : { m: e.pitch ?? null, n: e.pitch == null };
    bars.push({ a: Math.sqrt(m / peak), m: k.m != null ? k.m + semis : null, n: !!k.n });
  }
  return bars;
}
