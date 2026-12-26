// Cuts the microphone stream into phrases with a level gate: a phrase starts
// when the level rises above the threshold and ends after a silence.
export const rmsDb = (c) => {
  let s = 0;
  for (let i = 0; i < c.length; i++) s += c[i] * c[i];
  return 10 * Math.log10(s / c.length + 1e-12);
};

export class Segmenter {
  // cfg() returns the current { threshold (dB), pause (s), minDur (s), minLoud (dB), maxDur? (s) }.
  // onPhrase(samples, { t0, tEnd }) gets audio-clock times of the first sample
  // and of the end of the last loud chunk.
  constructor(sr, cfg, onPhrase) {
    this.sr = sr; this.cfg = cfg; this.onPhrase = onPhrase;
    this.pre = [];
    this.reset();
  }
  reset() {
    this.active = false; this.chunks = []; this.silent = 0; this.len = 0; this.maxDb = -120; this.longGap = 0;
    this.pre.length = 0;
  }
  feed(chunk, db, t) {
    const c = this.cfg(), sr = this.sr, loud = db > c.threshold;
    if (!this.active) {
      if (loud) {
        this.active = true;
        this.t0 = this.pre.length ? this.pre[0].t : t;
        this.chunks = [...this.pre.map((p) => p.chunk), chunk];
        this.pre.length = 0;
        this.len = this.chunks.reduce((n, x) => n + x.length, 0);
        this.silent = 0; this.maxDb = db; this.longGap = 0;
        this.tEnd = t + chunk.length / sr;
        return 'start';
      }
      this.pre.push({ chunk, t });
      if (this.pre.length > 4) this.pre.shift(); // ~40 ms of lead-in so attacks are not clipped
      return null;
    }
    this.chunks.push(chunk);
    this.len += chunk.length;
    if (loud) {
      // A phrase with gaps in it (a rhythm) earns a longer wait before it is
      // taken to be over, so it is not cut off between two hits.
      if (this.silent / sr > 0.08) this.longGap = Math.max(this.longGap, this.silent / sr);
      this.silent = 0;
      this.tEnd = t + chunk.length / sr;
    } else this.silent += chunk.length;
    this.maxDb = Math.max(this.maxDb, db);
    const hang = Math.min(Math.max(c.pause, 1.2), Math.max(c.pause, 1.5 * this.longGap));
    if (this.silent / sr >= hang || this.len / sr > (c.maxDur || 20)) return this.finish();
    return null;
  }
  // End the phrase now (also called from outside, to cut one short).
  finish() {
    if (!this.active) return null;
    const c = this.cfg(), sr = this.sr;
    const keep = Math.max(0, this.len - this.silent + Math.round(0.08 * sr)); // drop the trailing silence
    const all = new Float32Array(this.len);
    let o = 0;
    for (const x of this.chunks) { all.set(x, o); o += x.length; }
    const meta = { t0: this.t0, tEnd: this.tEnd };
    // too short or too quiet to be worth keeping (a click, a chair)
    const worth = (this.len - this.silent) / sr >= c.minDur && this.maxDb >= c.threshold + c.minLoud;
    this.reset();
    if (worth) this.onPhrase(all.slice(0, Math.min(all.length, keep)), meta);
    return worth ? 'phrase' : 'end';
  }
}
