// The front panel's picture of the bank: every recording is a ring, scattered
// round the play button and staying where it was put. Its loudness from start
// to end is wrapped once round, drawn both outwards and inwards from the
// circle, each stretch in the colour of its pitch (grey where it is noise).
//
// Each ring has a play head at its top that is not drawn: the ring is turned
// so that the moment of the recording that is sounding is under it. It turns
// forwards as the sound plays, backwards when it is played backwards, faster
// when it is played higher, and stays where the last sound left it. With more
// than one piece of a recording sounding, it shows the one that started last.
//
// While the microphone is open, what it hears is drawn round the play button,
// and a new recording starts there before going to its place.
const TURN = 4; // seconds for the microphone's trace to go once round the play button
const SEAM = 0.95; // how much of the circle a recording covers: the rest is the gap between its end and its start
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const ease = (f) => f * f * (3 - 2 * f);
const GREY = '#8E97A8';

// colour: a colour for a pitch (a MIDI note number)
// still: no movement of things on their way to their places (reduced motion, or a test)
export function createOrbit(canvas, { colour, still = () => false }) {
  let g = canvas.getContext('2d');
  const lit = []; // what is sounding or about to: { p, pos, rate, when, dur, round }
  const levels = []; // the microphone's level, one a frame
  let geo = null, size = 30, wrote = 0, stale = true, was = '';
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { stale = true; }).observe(canvas);

  // The canvas is measured when its size changes, not at every frame: asking for its size makes the page lay itself out.
  function measure() {
    if (geo && !stale) return geo;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return (geo = null);
    stale = typeof ResizeObserver === 'undefined'; was = '';
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const side = Math.min(w, h), btn = side * 0.18; // the play button's radius (see .jump in looper.css)
    geo = { w, h, dpr, cx: w / 2, cy: h / 2, btn, trace: btn + 9, unit: side / 350 };
    return geo;
  }
  // How big a ring is (its radius at its loudest): smaller as the bank fills, and on a small screen.
  const sizeFor = (n) => Math.max(11, (n <= 3 ? 44 : n <= 6 ? 36 : n <= 10 ? 29 : n <= 16 ? 24 : 20) * geo.unit);

  // A place for a new recording: of many tries, the one furthest from the rings already there. It is
  // kept as a share of the panel's size, and the tries come from the recording's number, so it does not move.
  function settle(p, bank) {
    let seed = (p.id * 2654435761) >>> 0;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const { w, h, btn } = geo, r = 30 * geo.unit, clear = btn + 30 * geo.unit + r, others = bank.filter((q) => q !== p && q.spot);
    let best = null, most = -1;
    for (let i = 0; i < 80; i++) {
      const u = (rnd() * 2 - 1) * (1 - (2 * (r + 10)) / w), v = (rnd() * 2 - 1) * (1 - (2 * (r + 10)) / h), x = (u * w) / 2, y = (v * h) / 2;
      if (Math.hypot(x, y) < clear) continue; // on the play button
      if (Math.abs(x) > w / 2 - 54 - r && y < -h / 2 + 54 + r) continue; // on the two buttons in the top corners
      const d = Math.min(Math.hypot(x, y) - clear + r, ...others.map((q) => Math.hypot(x - (q.spot.u * w) / 2, y - (q.spot.v * h) / 2)));
      if (d > most) { most = d; best = { u, v }; }
    }
    p.spot = best || { u: 0, v: 0.8 };
  }

  // A recording's outline: its loudness at about sixty moments a second, as shares of its loudest, and
  // the colour of each. Worked out once.
  function outline(p) {
    if (p.outline) return p.outline;
    const x = p.buffer.getChannelData(0), n = Math.round(clamp(p.duration * 60, 48, 260)), amps = [], tints = [];
    let top = 1e-5;
    for (let i = 0; i < n; i++) {
      let m = 0;
      for (let j = Math.floor((i / n) * x.length), e = Math.floor(((i + 1) / n) * x.length); j < e; j++) m = Math.max(m, Math.abs(x[j]));
      amps.push(m); top = Math.max(top, m);
      const b = p.bars[Math.min(p.bars.length - 1, Math.floor(((i + 0.5) / n) * p.bars.length))];
      tints.push(b && b.m != null ? colour(b.m + 12) : GREY);
    }
    const a = amps.map((v) => Math.sqrt(v / top));
    return (p.outline = { n, tints, a: a.map((v, i) => (a[Math.max(0, i - 1)] + 2 * v + a[Math.min(n - 1, i + 1)]) / 4) });
  }
  // Where in a recording the play head is at audio-clock time `t`, in seconds from its start.
  function headOf(e, t) {
    const gone = clamp(t - e.when, 0, e.dur) * e.rate;
    if (e.round) return e.round.from + (((gone % e.round.span) + e.round.span) % e.round.span); // a held note goes round the held part
    return clamp(e.pos + gone, 0, e.p.duration);
  }

  // A recording's ring drawn once, with its start at the top, and kept as a picture: at each frame the
  // picture is only turned and laid down. It is drawn again when the rings change size.
  function sprite(p) {
    const key = size + ':' + geo.dpr;
    if (p.sprite && p.sprite.key === key) return p.sprite;
    const half = Math.ceil(size + 2), c = (p.sprite && p.sprite.c) || document.createElement('canvas'), main = g;
    c.width = c.height = Math.round(2 * half * geo.dpr);
    g = c.getContext('2d');
    g.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
    const head = p.head; p.head = 0;
    ring(p, half, half, size * 0.62, size * 0.38, 1);
    p.head = head; g = main;
    return (p.sprite = { key, c, half });
  }
  function stamp(p, x, y, alpha) {
    const sp = sprite(p), a = -((p.head || 0) / p.duration) * 2 * Math.PI * SEAM, cos = Math.cos(a) * geo.dpr, sin = Math.sin(a) * geo.dpr;
    g.setTransform(cos, sin, -sin, cos, x * geo.dpr, y * geo.dpr);
    g.globalAlpha = alpha;
    g.drawImage(sp.c, -sp.half, -sp.half, 2 * sp.half, 2 * sp.half);
  }

  // One recording at (x, y): `mid` is the radius of its circle, `reach` how far its loudest moment stands out and in.
  function ring(p, x, y, mid, reach, alpha) {
    const o = outline(p), n = o.n, turn = -Math.PI / 2 - ((p.head || 0) / p.duration) * 2 * Math.PI * SEAM; // the moment sounding is at the top
    g.globalAlpha = alpha;
    for (let i = 0; i < n;) { // each stretch of one colour is one filled band: out along the outside, back along the inside
      let j = i;
      while (j < n && o.tints[j] === o.tints[i]) j++;
      g.beginPath();
      for (let k = i; k <= j; k++) { const a = turn + (k / n) * 2 * Math.PI * SEAM, r = mid + Math.max(0.6, o.a[Math.min(k, n - 1)] * reach); g[k === i ? 'moveTo' : 'lineTo'](x + Math.cos(a) * r, y + Math.sin(a) * r); }
      for (let k = j; k >= i; k--) { const a = turn + (k / n) * 2 * Math.PI * SEAM, r = Math.max(1, mid - Math.max(0.6, o.a[Math.min(k, n - 1)] * reach)); g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); }
      g.closePath();
      g.fillStyle = o.tints[i]; g.fill();
      i = j;
    }
  }

  return {
    // A piece of a recording is about to sound (times are the audio clock's).
    //   p, pos   the recording, and where in it the sound starts (seconds)
    //   rate     how fast it is played: 2 is an octave up, less than 0 is backwards
    //   dur      for how long, as heard
    //   round    { from, span }: it goes round this stretch for as long as it lasts
    note(e) {
      lit.push(e);
      if (lit.length > 256) lit.shift();
    },
    // A recording has just gone into the bank. It is drawn round the play button, then goes to its place.
    arrive(p, slow = false) { p.came = still() || !geo ? null : performance.now(); p.slow = slow; was = ''; },
    // The recording whose ring is at this point of the canvas, if there is one.
    at(x, y) {
      if (!geo) return null;
      let best = null, d = size + 8;
      for (const p of this.bank || []) { if (!p.spot) continue; const dd = Math.hypot(geo.cx + (p.spot.u * geo.w) / 2 - x, geo.cy + (p.spot.v * geo.h) / 2 - y); if (dd < d) { d = dd; best = p; } }
      return best;
    },
    // st: { bank, used (recordings the band is playing from), t (the audio clock, as heard), open, hot, level (0 to 1), aud ({ p, t }: a recording being heard on its own) }
    // Returns whether anything is moving, so that the caller knows whether to come back soon.
    draw(st) {
      if (!measure()) return false;
      this.bank = st.bank;
      const now = performance.now(), { cx, cy, w, h } = geo, t = st.t;
      size = Math.round(sizeFor(st.bank.length) * 2) / 2;

      // where each play head is: at the sound that started last; when that is over, where it stopped
      const newest = new Map(), on = new Set();
      for (let i = lit.length - 1; i >= 0; i--) {
        const e = lit[i];
        if (e.when > t) continue;
        const was = newest.get(e.p);
        if (!was || e.when > was.when) newest.set(e.p, e);
        if (t < e.when + e.dur) on.add(e.p);
        else if (t > e.when + e.dur + 0.5) lit.splice(i, 1); // it is over: its place has been taken up below
      }
      for (const [p, e] of newest) p.head = headOf(e, t);
      if (st.aud) { st.aud.p.head = clamp(st.aud.t, 0, st.aud.p.duration); on.add(st.aud.p); } // heard on its own

      // what there is to draw; if it is what is already there, nothing is drawn
      let moving = st.open || on.size > 0, key = size + (st.open ? 'o' : wrote ? 'c' : '');
      const todo = [];
      for (const p of st.bank) {
        if (!p.spot) settle(p, st.bank);
        const alpha = on.has(p) ? 1 : st.used.has(p) ? 0.62 : 0.28, hold = p.slow ? 700 : 250, f = p.came == null ? 1 : clamp((now - p.came - hold) / (p.slow ? 900 : 650));
        if (f < 1) moving = true; else p.came = null;
        todo.push({ p, alpha, f });
        key += '|' + p.id + ',' + alpha + ',' + (f < 1 ? now : Math.round(((p.head || 0) / p.duration) * 4000));
      }
      if (!st.open && key === was) return moving;
      was = key;

      g.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      // the microphone, round the play button: the newest level leads, a gap ahead of it
      if (st.open) {
        const n = Math.round(TURN * 30);
        levels[wrote++ % n] = { a: st.level, hot: st.hot };
        g.lineCap = 'round'; g.lineWidth = 2.5; g.globalAlpha = 0.9;
        for (const hot of [false, true]) { // each colour in one stroke
          g.strokeStyle = hot ? '#FF9A8C' : '#5A6478';
          g.beginPath();
          for (let i = 0; i < Math.min(wrote, n); i++) {
            const b = levels[i];
            if (b.hot !== hot || (((wrote - 1 - i) % n) + n) % n > n - 6) continue; // (how many frames ago)
            const a = -Math.PI / 2 + (i / n) * 2 * Math.PI, len = Math.max(1, b.a * 18 * geo.unit), c = Math.cos(a), s = Math.sin(a);
            g.moveTo(cx + c * geo.trace, cy + s * geo.trace); g.lineTo(cx + c * (geo.trace + len), cy + s * (geo.trace + len));
          }
          g.stroke();
        }
      } else { wrote = 0; levels.length = 0; }

      for (const { p, alpha, f } of todo) {
        const x = cx + (p.spot.u * w) / 2, y = cy + (p.spot.v * h) / 2;
        if (f >= 1) { stamp(p, x, y, alpha); continue; }
        // on its way from the play button to its place
        const e = ease(f), mid = geo.trace + 10 * geo.unit + (size * 0.62 - geo.trace - 10 * geo.unit) * e, reach = 10 * geo.unit + (size * 0.38 - 10 * geo.unit) * e;
        g.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
        ring(p, cx + (x - cx) * e, cy + (y - cy) * e, mid, reach, 1 - (1 - alpha) * e);
      }
      g.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
      g.globalAlpha = 1;
      return moving;
    },
  };
}
