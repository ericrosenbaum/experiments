// Pinning known words to the audio ("forced alignment"). A CTC speech model
// (wav2vec2) gives, for every 20 ms of sound, how likely each letter is. The
// best path through those frames that spells out the words in order says
// where each word starts and ends. Pure, so it runs in a worker and in Node.

// logits: Float32Array of T x V raw scores. Returns log-probabilities.
export function logSoftmax(d, T, V) {
  const lp = new Float32Array(T * V);
  for (let t = 0; t < T; t++) {
    let m = -Infinity, s = 0;
    for (let v = 0; v < V; v++) m = Math.max(m, d[t * V + v]);
    for (let v = 0; v < V; v++) s += Math.exp(d[t * V + v] - m);
    const z = m + Math.log(s);
    for (let v = 0; v < V; v++) lp[t * V + v] = d[t * V + v] - z;
  }
  return lp;
}

// F: { T, V, lp, id(letter), step } with step the seconds per frame and id()
// giving the model's number for a capital letter, an apostrophe or '|' (the
// space between words); blank is 0.
// words: the words said, in order. Returns, for each, { t0, t1, score } where
// score (0..1) is how sure the model is of its letters there, or null for a
// word with no letters. Returns all nulls if the words cannot fit.
export function align(F, words) {
  const { T, V, lp, id } = F, toks = [], owner = [];
  words.forEach((w, wi) => {
    const cs = w.toUpperCase().replace(/[’]/g, "'").replace(/[^A-Z']/g, '');
    if (!cs) return;
    if (toks.length) { toks.push(id('|')); owner.push(-1); }
    for (const c of cs) { toks.push(id(c)); owner.push(wi); }
  });
  const L = toks.length, S = 2 * L + 1, NEG = -1e30;
  if (!L || T < L || toks.some((t) => t == null)) return words.map(() => null);
  const tokAt = (s) => (s % 2 ? toks[(s - 1) >> 1] : 0); // odd states are letters, even ones the blank between
  let prev = new Float32Array(S).fill(NEG);
  const back = new Uint8Array(T * S);
  prev[0] = lp[0]; prev[1] = lp[tokAt(1)];
  for (let t = 1; t < T; t++) {
    const cur = new Float32Array(S).fill(NEG);
    for (let s = Math.max(0, S - 2 * (T - t)); s < Math.min(S, 2 * t + 2); s++) {
      let b = prev[s], k = 0;
      if (s > 0 && prev[s - 1] > b) { b = prev[s - 1]; k = 1; }
      if (s > 1 && s % 2 && tokAt(s) !== tokAt(s - 2) && prev[s - 2] > b) { b = prev[s - 2]; k = 2; }
      cur[s] = b + lp[t * V + tokAt(s)]; back[t * S + s] = k;
    }
    prev = cur;
  }
  let s = prev[S - 1] > prev[S - 2] ? S - 1 : S - 2;
  const first = new Array(L).fill(-1), last = new Array(L).fill(-1), sum = new Array(L).fill(0), cnt = new Array(L).fill(0);
  for (let t = T - 1; t >= 0; t--) {
    if (s % 2) { const i = (s - 1) >> 1; first[i] = t; if (last[i] < 0) last[i] = t; sum[i] += lp[t * V + toks[i]]; cnt[i]++; }
    s -= back[t * S + s];
  }
  const out = words.map(() => null);
  for (let i = 0; i < L; i++) {
    const w = owner[i];
    if (w < 0 || first[i] < 0) continue;
    out[w] ??= { f0: first[i], f1: last[i], score: 0, n: 0 };
    out[w].f1 = last[i]; out[w].score += sum[i] / cnt[i]; out[w].n++;
  }
  return out.map((o) => o && { t0: o.f0 * F.step, t1: (o.f1 + 1) * F.step, score: Math.exp(o.score / o.n) });
}
