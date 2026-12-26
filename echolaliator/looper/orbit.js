// The front panel's picture of the bank: every slice of every recording is a
// closed shape, its loudness from start to end wrapped once round a ring, in
// the colour of its pitch (grey if it is noise). A shape keeps the place it
// was given, near the others cut from the same recording, so a sound can be
// known by its outline, its colour and where it is. When a slice sounds, its
// shape lights up and is given a push round.
//
// While the microphone is open, what it hears is drawn the same way round the
// play button. A new recording is shown there whole, and then its slices leave
// for their places.
const TURN = 4; // seconds for the microphone's trace to go once round the play button
const POINTS = 40; // points round a shape
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const ease = (f) => f * f * (3 - 2 * f);

// colour: a colour for a pitch (a MIDI note number)
// still: no movement (reduced motion, or a test)
export function createOrbit(canvas, { colour, still = () => false }) {
  const g = canvas.getContext('2d');
  const lit = []; // slices sounding now or lately: { cut, when, end }
  const levels = []; // the microphone's level, one a frame
  let geo = null, size = 24, wrote = 0, last = 0;

  function measure() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return (geo = null);
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const side = Math.min(w, h), btn = side * 0.18; // the play button's radius (see .jump in looper.css)
    geo = { w, h, dpr, cx: w / 2, cy: h / 2, btn, trace: btn + 9, unit: side / 350 };
    return geo;
  }
  // How big a shape is (its radius at its loudest): smaller as the bank fills, and on a small screen.
  const sizeFor = (n) => Math.max(7, (n <= 4 ? 30 : n <= 8 ? 25 : n <= 14 ? 21 : n <= 24 ? 17 : n <= 40 ? 14 : n <= 70 ? 11.5 : 9.5) * geo.unit);

  // The outline of a slice: how loud it is at each of POINTS moments, from its start to where it has
  // died away, as shares of its loudest moment. Worked out once.
  function outline(c) {
    if (c.env) return c.env;
    const x = c.phrase.buffer.getChannelData(0), sr = c.phrase.buffer.sampleRate, a = Math.floor(c.t * sr), b = Math.min(x.length, Math.floor((c.t + c.dur) * sr));
    const win = Math.max(1, Math.floor(0.004 * sr)), peaks = [];
    for (let i = a; i < b; i += win) { let m = 0; for (let j = i, e = Math.min(b, i + win); j < e; j++) m = Math.max(m, Math.abs(x[j])); peaks.push(m); }
    const top = Math.max(1e-5, ...peaks);
    let end = peaks.length;
    while (end > 10 && peaks[end - 1] < 0.06 * top) end--; // the silence after it is not part of its shape
    const env = Array.from({ length: POINTS }, (_, i) => {
      const from = Math.floor((i / POINTS) * end), to = Math.max(from + 1, Math.floor(((i + 1) / POINTS) * end));
      let m = 0;
      for (let j = from; j < to; j++) m = Math.max(m, peaks[j]);
      return Math.sqrt(m / top);
    });
    return (c.env = env.map((v, i) => (env[(i + POINTS - 1) % POINTS] * (i ? 1 : 0) + 2 * v + env[(i + 1) % POINTS] * (i < POINTS - 1 ? 1 : 0)) / (2 + (i ? 1 : 0) + (i < POINTS - 1 ? 1 : 0)))); // a little smoothing; its start stays sharp
  }

  // A place for a new slice: of many tries, one well clear of the shapes already there and close to
  // the others from its own recording. It is kept as a share of the panel's size, and the tries come
  // from the slice's own numbers, so it does not move.
  function settle(c, bank, count) {
    const p = c.phrase;
    let seed = ((p.id * 2654435761) ^ (p.cuts.indexOf(c) * 40503 + 977)) >>> 0;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const { w, h, btn } = geo, r = sizeFor(count), clear = btn + 24 * geo.unit + r;
    const others = bank.flatMap((q) => q.cuts).filter((o) => o !== c && o.spot).map((o) => ({ x: (o.spot.u * w) / 2, y: (o.spot.v * h) / 2, kin: o.phrase === p }));
    const kin = others.filter((o) => o.kin), home = kin.length ? { x: kin.reduce((s, o) => s + o.x, 0) / kin.length, y: kin.reduce((s, o) => s + o.y, 0) / kin.length } : null;
    let best = null, most = -Infinity;
    for (let i = 0; i < 160; i++) {
      const u = (rnd() * 2 - 1) * (1 - (2 * (r + 6)) / w), v = (rnd() * 2 - 1) * (1 - (2 * (r + 6)) / h), x = (u * w) / 2, y = (v * h) / 2;
      if (Math.hypot(x, y) < clear) continue; // on the play button
      if (Math.abs(x) > w / 2 - 54 - r && y < -h / 2 + 54 + r) continue; // on the two buttons in the top corners
      const room = Math.min(...others.map((o) => Math.hypot(x - o.x, y - o.y)), 1e9);
      const score = Math.min(room, 2.5 * r) * (home ? 1 : 0.4) + (home ? -0.35 * Math.hypot(x - home.x, y - home.y) : Math.min(room, 6 * r)); // a recording's first slice goes where there is most room
      if (score > most) { most = score; best = { u, v }; }
    }
    c.spot = best || { u: 0, v: 0.85 };
  }

  // One slice at (x, y), `r` across at its loudest. on: is it sounding?
  function shape(c, x, y, r, alpha, on) {
    const env = outline(c), core = r * 0.42, rot = (c.rot || 0) - Math.PI / 2, tint = c.pitch != null ? colour(c.pitch + 12) : '#8E97A8';
    g.beginPath();
    for (let i = 0; i <= POINTS; i++) {
      const a = rot + (i / POINTS) * 2 * Math.PI, rr = core + (i === POINTS ? 0 : env[i]) * (r - core); // from its last moment back in to the ring, and round to its first
      g[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    g.closePath();
    g.moveTo(x + core * 0.62, y); g.arc(x, y, core * 0.62, 0, 2 * Math.PI, true); // the hole in the middle
    g.globalAlpha = on ? 1 : alpha; g.fillStyle = tint; g.fill('evenodd');
    if (on) { g.globalAlpha = 0.9; g.strokeStyle = '#FFFFFF'; g.lineWidth = 1.5; g.lineJoin = 'round'; g.stroke(); }
  }
  // A whole recording round the play button, as the microphone's trace was: for the moment before its slices leave.
  function whole(p, alpha) {
    const n = p.bars.length;
    g.lineCap = 'round'; g.lineWidth = 2.5; g.globalAlpha = alpha;
    for (let i = 0; i < n; i++) {
      const b = p.bars[i], a = -Math.PI / 2 + ((i + 0.5) / n) * 2 * Math.PI * 0.94, len = Math.max(1, b.a * 18 * geo.unit);
      g.strokeStyle = b.m != null ? colour(b.m + 12) : '#8E97A8';
      g.beginPath(); g.moveTo(geo.cx + Math.cos(a) * geo.trace, geo.cy + Math.sin(a) * geo.trace); g.lineTo(geo.cx + Math.cos(a) * (geo.trace + len), geo.cy + Math.sin(a) * (geo.trace + len)); g.stroke();
    }
  }

  return {
    // A slice is about to sound (times are the audio clock's).
    note(e) {
      lit.push({ cut: e.cut, when: e.when, end: e.when + Math.max(0.1, e.dur) });
      if (lit.length > 256) lit.shift();
    },
    // A recording has just gone into the bank. It is drawn round the play button, then its slices go to their places.
    arrive(p, slow = false) { p.came = still() || !canvas.clientWidth ? -1e9 : performance.now(); p.slow = slow; },
    // The slice whose shape is at this point of the canvas, if there is one.
    at(x, y) {
      if (!geo) return null;
      let best = null, d = Math.max(size + 4, 16);
      for (const p of this.bank || []) for (const c of p.cuts) { if (!c.spot) continue; const dd = Math.hypot(geo.cx + (c.spot.u * geo.w) / 2 - x, geo.cy + (c.spot.v * geo.h) / 2 - y); if (dd < d) { d = dd; best = c; } }
      return best;
    },
    // st: { bank, used (the slices the band is playing), t (the audio clock, as heard), open, hot, level (0 to 1), aud ({ p, t }: a recording being heard on its own) }
    draw(st) {
      if (!measure()) return;
      this.bank = st.bank;
      const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000), quick = still(), { cx, cy, w, h } = geo, t = st.t;
      last = now;
      g.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const count = st.bank.reduce((s, p) => s + p.cuts.length, 0), want = sizeFor(count);
      size = quick ? want : size + (want - size) * 0.2;

      // the microphone, round the play button: the newest level leads, a gap ahead of it
      if (st.open) {
        const n = Math.round(TURN * 30);
        levels[wrote++ % n] = { a: st.level, hot: st.hot };
        g.lineCap = 'round'; g.lineWidth = 2.5;
        for (let i = 0; i < Math.min(wrote, n); i++) {
          const behind = (((wrote - 1 - i) % n) + n) % n; // how many frames ago
          if (behind > n - 6) continue;
          const b = levels[i], a = -Math.PI / 2 + (i / n) * 2 * Math.PI, len = Math.max(1, b.a * 18 * geo.unit);
          g.globalAlpha = 0.9; g.strokeStyle = b.hot ? '#FF9A8C' : '#5A6478';
          g.beginPath(); g.moveTo(cx + Math.cos(a) * geo.trace, cy + Math.sin(a) * geo.trace); g.lineTo(cx + Math.cos(a) * (geo.trace + len), cy + Math.sin(a) * (geo.trace + len)); g.stroke();
        }
      } else { wrote = 0; levels.length = 0; }

      // what is sounding, and a push for its shape each time it starts
      const on = new Set();
      for (let i = lit.length - 1; i >= 0; i--) {
        const e = lit[i];
        if (t > e.end + 0.2) { lit.splice(i, 1); continue; }
        if (e.when > t) continue;
        if (!e.pushed) { e.pushed = true; e.cut.vel = Math.min(8, (e.cut.vel || 0) + 3); }
        if (t < e.end) on.add(e.cut);
      }
      if (st.aud) for (const c of st.aud.p.cuts) if (st.aud.t >= c.t && st.aud.t < c.t + c.dur) { on.add(c); c.vel = Math.max(c.vel || 0, 3); } // heard on its own: each slice in turn

      for (const p of st.bank) {
        const hold = p.slow ? 800 : 300, since = p.came == null ? 1e9 : now - p.came, gap = Math.min(90, 500 / p.cuts.length), fly = p.slow ? 800 : 600;
        if (since < hold + 200) whole(p, clamp(1 - (since - hold) / 200));
        p.cuts.forEach((c, i) => {
          if (!c.spot) settle(c, st.bank, count);
          if (!quick) { c.rot = (c.rot || 0) + (c.vel || 0) * dt; c.vel = (c.vel || 0) * Math.exp(-dt * 2.4); }
          const x = cx + (c.spot.u * w) / 2, y = cy + (c.spot.v * h) / 2, lit = on.has(c), alpha = st.used.has(c) ? 0.8 : 0.3;
          const f = clamp((since - hold - i * gap) / fly);
          if (f <= 0) return; // still part of the recording round the play button
          if (f >= 1) { shape(c, x, y, size * (lit ? 1.15 : 1), alpha, lit); return; }
          // on its way: from where it was in the recording, round the play button
          const e = ease(f), a = -Math.PI / 2 + ((c.t + c.dur / 2) / p.duration) * 2 * Math.PI * 0.94, x0 = cx + Math.cos(a) * (geo.trace + 8), y0 = cy + Math.sin(a) * (geo.trace + 8);
          shape(c, x0 + (x - x0) * e, y0 + (y - y0) * e, size * (0.35 + 0.65 * e), 1 - (1 - alpha) * e, lit);
        });
      }
      g.globalAlpha = 1;
    },
  };
}
