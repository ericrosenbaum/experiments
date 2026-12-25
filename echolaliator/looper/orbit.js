// The front panel's picture of the bank: every recording is a ring, its
// loudness from start to end wrapped once round, each part of it coloured by
// its pitch (grey where it is noise). A ring keeps the place it was given, so
// a sound can be known by its shape, its colours and where it is. When a
// piece of a recording sounds, that stretch of its ring lights up and the
// ring is given a push round.
//
// While the microphone is open, what it hears is drawn the same way round the
// play button, and a new recording starts there before going to its place.
const TURN = 4; // seconds for the microphone's trace to go once round the play button
const SEAM = 0.94; // how much of the circle a recording covers: the rest is the gap between its end and its start
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const ease = (f) => f * f * (3 - 2 * f);

// colour: a colour for a pitch (a MIDI note number)
// still: no movement (reduced motion, or a test)
export function createOrbit(canvas, { colour, still = () => false }) {
  const g = canvas.getContext('2d');
  const lit = []; // pieces sounding now or lately: { cut, when, end }
  const levels = []; // the microphone's level, one a frame
  let geo = null, size = 30, wrote = 0, last = 0, heardAud = null;

  function measure() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return (geo = null);
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const side = Math.min(w, h), btn = side * 0.18; // the play button's radius (see .jump in looper.css)
    geo = { w, h, dpr, cx: w / 2, cy: h / 2, btn, trace: btn + 9, unit: side / 350 };
    return geo;
  }
  // How big a ring is: smaller as the bank fills, and on a small screen.
  const sizeFor = (n) => Math.max(11, (n <= 3 ? 42 : n <= 6 ? 34 : n <= 10 ? 25 : n <= 16 ? 21 : 18) * geo.unit);

  // A place for a new recording: of sixty tries, the one furthest from the rings already there. It is
  // kept as a share of the panel's size, and the tries come from the recording's number, so it does not move.
  function settle(p, bank) {
    let seed = (p.id * 2654435761) >>> 0;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const { w, h, btn } = geo, r = 30 * geo.unit, clear = btn + 30 * geo.unit + r, others = bank.filter((q) => q !== p && q.spot);
    let best = null, most = -1;
    for (let i = 0; i < 60; i++) {
      const u = (rnd() * 2 - 1) * (1 - (2 * (r + 10)) / w), v = (rnd() * 2 - 1) * (1 - (2 * (r + 10)) / h), x = (u * w) / 2, y = (v * h) / 2;
      if (Math.hypot(x, y) < clear) continue; // on the play button
      if (Math.abs(x) > w / 2 - 54 - r && y < -h / 2 + 54 + r) continue; // on the two buttons in the top corners
      const d = Math.min(Math.hypot(x, y) - clear + r, ...others.map((q) => Math.hypot(x - (q.spot.u * w) / 2, y - (q.spot.v * h) / 2)));
      if (d > most) { most = d; best = { u, v }; }
    }
    p.spot = best || { u: 0, v: 0.8 };
  }

  // One recording as a ring at (x, y): `inner` is the radius of its quiet parts, `reach` how far its loudest part stands out.
  // from, to: the stretch of it that is sounding, in seconds (or null)
  function ring(p, x, y, inner, reach, alpha, from, to) {
    const n = p.bars.length, rot = (p.rot || 0) - Math.PI / 2;
    g.lineCap = 'round';
    g.lineWidth = clamp(((2 * Math.PI * inner) / n) * 0.62, 1, 3.5);
    g.globalAlpha = alpha * 0.35; g.strokeStyle = '#8E97A8';
    const thin = g.lineWidth; g.lineWidth = 1;
    g.beginPath(); g.arc(x, y, inner, 0, 7); g.stroke();
    g.lineWidth = thin;
    for (let i = 0; i < n; i++) {
      const b = p.bars[i], time = ((i + 0.5) / n) * p.duration, on = from != null && time >= from && time < to;
      const a = rot + ((i + 0.5) / n) * 2 * Math.PI * SEAM, len = Math.max(0.5, b.a * reach * (on ? 1.25 : 1)), c = Math.cos(a), s = Math.sin(a);
      g.globalAlpha = on ? 1 : alpha;
      g.strokeStyle = on ? '#FFFFFF' : b.m != null ? colour(b.m + 12) : '#8E97A8';
      g.beginPath(); g.moveTo(x + c * inner, y + s * inner); g.lineTo(x + c * (inner + len), y + s * (inner + len)); g.stroke();
      if (on && b.m != null) { g.strokeStyle = colour(b.m + 12); g.globalAlpha = 1; g.beginPath(); g.moveTo(x + c * inner, y + s * inner); g.lineTo(x + c * (inner + len * 0.55), y + s * (inner + len * 0.55)); g.stroke(); } // lit at the tip, still its own colour at the root
    }
  }

  return {
    // A piece of a recording is about to sound (times are the audio clock's).
    note(e) {
      lit.push({ cut: e.cut, when: e.when, end: e.when + Math.max(0.1, e.dur) });
      if (lit.length > 256) lit.shift();
    },
    // A recording has just gone into the bank. It is drawn round the play button, then goes to its place.
    arrive(p, slow = false) { p.came = still() || !canvas.clientWidth ? -1e9 : performance.now(); p.slow = slow; },
    // The recording whose ring is at this point of the canvas, if there is one.
    at(x, y) {
      if (!geo) return null;
      let best = null, d = size + 8;
      for (const p of this.bank || []) { if (!p.spot) continue; const dd = Math.hypot(geo.cx + (p.spot.u * geo.w) / 2 - x, geo.cy + (p.spot.v * geo.h) / 2 - y); if (dd < d) { d = dd; best = p; } }
      return best;
    },
    // st: { bank, used (recordings the band is playing from), t (the audio clock, as heard), open, hot, level (0 to 1), aud ({ p, t }: a recording being heard on its own) }
    draw(st) {
      if (!measure()) return;
      this.bank = st.bank;
      const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000), quick = still(), { cx, cy, w, h } = geo, t = st.t;
      last = now;
      g.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const want = sizeFor(st.bank.length);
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

      // what is sounding: the stretch of each recording, and a push for its ring each time a piece starts
      const on = new Map();
      for (let i = lit.length - 1; i >= 0; i--) {
        const e = lit[i], p = e.cut.phrase;
        if (t > e.end + 0.2) { lit.splice(i, 1); continue; }
        if (e.when > t) continue;
        if (!e.pushed) { e.pushed = true; p.vel = Math.min(7, (p.vel || 0) + 2.4); }
        if (t < e.end) { const was = on.get(p); on.set(p, was ? { from: Math.min(was.from, e.cut.t), to: Math.max(was.to, e.cut.t + e.cut.dur) } : { from: e.cut.t, to: e.cut.t + e.cut.dur }); }
      }
      if (st.aud) { // heard on its own: the light goes round with the sound
        if (heardAud !== st.aud.p) { heardAud = st.aud.p; st.aud.p.vel = Math.min(7, (st.aud.p.vel || 0) + 3); }
        on.set(st.aud.p, { from: st.aud.t - 0.12, to: st.aud.t + 0.03 });
      } else heardAud = null;

      for (const p of st.bank) {
        if (!p.spot) settle(p, st.bank);
        if (!quick) { p.rot = (p.rot || 0) + (p.vel || 0) * dt; p.vel = (p.vel || 0) * Math.exp(-dt * 2.2); }
        const x = cx + (p.spot.u * w) / 2, y = cy + (p.spot.v * h) / 2, o = on.get(p), alpha = st.used.has(p) ? 0.75 : 0.32;
        const hold = p.slow ? 700 : 250, f = p.came == null ? 1 : clamp((now - p.came - hold) / (p.slow ? 900 : 650)), e = ease(f);
        if (f >= 1) { ring(p, x, y, size * 0.5 * (o ? 1.08 : 1), size * 0.5, alpha, o && o.from, o && o.to); continue; }
        // on its way from the play button to its place
        const inner = geo.trace + (size * 0.5 - geo.trace) * e, reach = 18 * geo.unit + (size * 0.5 - 18 * geo.unit) * e;
        ring(p, cx + (x - cx) * e, cy + (y - cy) * e, inner, reach, 1 - (1 - alpha) * e, o && o.from, o && o.to);
      }
      g.globalAlpha = 1;
    },
  };
}
