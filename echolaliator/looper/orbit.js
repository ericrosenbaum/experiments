// The front panel's picture of the bank: one dot for every slice of every
// recording, round the play button.
//
//   colour       what kind of sound the slice is (KINDS)
//   brightness   whether a part of the band is using it
//   while it sounds: it grows; it steps outside the ring when pitched up and
//   inside when pitched down; a long note stretches along the ring; an echo
//   leaves a trail; the hall gives it a glow; a doubled or driven sound gets
//   a heavy outline
//
// Above the ring is the lane: what the microphone hears while it is open, and
// otherwise the last recording. A new recording is shown there being cut into
// slices and sorted by kind, and then its slices fly down to their places.
export const KINDS = [
  { id: 'hit', one: 'a hit', many: 'Hits', color: '#FF7EB6' },
  { id: 'low', one: 'a low note', many: 'Low notes', color: '#5EA8FF' },
  { id: 'held', one: 'a held note', many: 'Held notes', color: '#4FD6C8' },
  { id: 'note', one: 'a note', many: 'Notes', color: '#B6E35C' },
];
const COLOR = Object.fromEntries(KINDS.map((k) => [k.id, k.color]));
const LANE_H = 44, LANE_GAP = 8; // the lane, and the space between it and the ring
const CUT = 0.5, SORT = 0.6, FLY = 0.65, AFTER = 0.5; // the stages of an arrival, in seconds
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));

// chordable: can this slice play chords? (the looper's own test)
// laneX: where the lane starts, to the right of the Record button
// still: no animation (reduced motion, or a test)
export function createOrbit(canvas, { chordable, laneX = 148, still = () => false }) {
  const g = canvas.getContext('2d');
  const lit = []; // slices sounding now or lately: { cut, track, when, end, shift, echo, verb, thick, long }
  const levels = []; // the microphone's level, newest last
  let geo = null, dot = 7.5, rings = 1, arrival = null, last = null, picked = null;

  // Below D3 is a low note; a steady held note can make chords; no pitch at all is a hit.
  const kind = (c) => c.kind || (c.kind = c.pitch == null ? 'hit' : c.pitch < 50 ? 'low' : chordable(c) ? 'held' : 'note');

  function measure() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return (geo = null);
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const ring = h - LANE_H - LANE_GAP;
    geo = { w, h, dpr, cx: w / 2, cy: LANE_H + LANE_GAP + ring / 2, R: ring / 2 - 32, lane: { x: laneX, y: 0, w: w - laneX, h: LANE_H } };
    return geo;
  }

  // Where every slice goes. One ring while the dots have room; two or three when the bank is full.
  function place(bank) {
    const n = bank.reduce((s, p) => s + p.cuts.length, 0);
    if (!n) { dot = 7.5; rings = 1; return; }
    const R = geo.R;
    for (const k of [1, 2, 3]) {
      const radii = k === 1 ? [R] : k === 2 ? [R - 9, R + 9] : [R - 9, R + 3, R + 15], sum = radii.reduce((a, b) => a + b, 0);
      const rows = radii.map(() => []);
      let ri = 0, count = 0;
      for (const p of bank) { // recordings in order, each ring taking its share
        if (ri < k - 1 && rows[ri].length && count + p.cuts.length / 2 > (n * radii[ri]) / sum) { ri++; count = 0; }
        rows[ri].push(p);
        count += p.cuts.length;
      }
      let pitch = 46; // from one dot to the next, along the ring
      rows.forEach((row, i) => { if (row.length) pitch = Math.min(pitch, (2 * Math.PI * radii[i]) / (row.reduce((s, p) => s + p.cuts.length, 0) + 0.7 * row.length)); });
      if (pitch < 13 && k < 3) continue;
      dot = clamp(pitch * 0.36, 1.5, 7.5);
      rings = k;
      rows.forEach((row, i) => {
        const r = radii[i], step = pitch / r;
        let a = -Math.PI / 2 + 0.35 * step;
        for (const p of row) {
          p.span = { a0: a, a1: a + step * (p.cuts.length - 1), r };
          for (const c of p.cuts) { c.to = { a, r }; a += step; }
          a += 0.7 * step; // a gap between one recording and the next
        }
      });
      return;
    }
  }
  const xy = (o, out = 0) => ({ x: geo.cx + (o.r + out) * Math.cos(o.a), y: geo.cy + (o.r + out) * Math.sin(o.a) });
  const disc = (p, r, colour, alpha = 1) => { g.globalAlpha = alpha; g.fillStyle = colour; g.beginPath(); g.arc(p.x, p.y, Math.max(0.5, r), 0, 7); g.fill(); };
  const hoop = (p, r, colour, alpha = 1, width = 1.5) => { g.globalAlpha = alpha; g.strokeStyle = colour; g.lineWidth = width; g.beginPath(); g.arc(p.x, p.y, Math.max(0.5, r), 0, 7); g.stroke(); };

  // ---------- the lane ----------
  const laneBars = () => Math.max(4, Math.floor((geo.lane.w - 12) / 6));
  const laneX0 = () => geo.lane.x + 6 + (geo.lane.w - 12 - laneBars() * 6 + 2) / 2;
  function bar(i, amp, colour, alpha) {
    const L = geo.lane, h = Math.max(2, amp * (L.h - 12));
    g.globalAlpha = alpha; g.fillStyle = colour;
    g.beginPath(); g.roundRect(laneX0() + i * 6, L.y + L.h / 2 - h / 2, 4, h, 2); g.fill();
  }
  // A recording in the lane. `sorted(i)`: has slice i been given its colour? `gone(i)`: how far it has flown (0 to 1).
  function drawPhrase(p, sorted, gone) {
    const n = laneBars();
    for (let i = 0; i < n; i++) {
      const time = ((i + 0.5) / n) * p.duration, b = p.bars[Math.min(p.bars.length - 1, Math.floor(((i + 0.5) / n) * p.bars.length))];
      let ci = -1;
      p.cuts.forEach((c, j) => { if (c.t <= time) ci = j; });
      if (ci < 0) bar(i, b ? b.a : 0, '#3A4254', 1);
      else bar(i, b ? b.a : 0, sorted(ci) ? COLOR[kind(p.cuts[ci])] : '#A3ACBB', 0.9 - 0.4 * gone(ci));
    }
  }
  const sliceX = (p, t) => laneX0() + (t / p.duration) * laneBars() * 6 - 1;
  function drawLane(st, now) {
    const L = geo.lane;
    g.globalAlpha = 1; g.fillStyle = '#1C212B';
    g.beginPath(); g.roundRect(L.x, L.y, L.w, L.h, 12); g.fill();
    if (st.open) { levels.push(st.level); while (levels.length > laneBars()) levels.shift(); }
    if (arrival) {
      const p = arrival.p, t = (now - arrival.t0) / 1000, s = arrival.s, n = p.cuts.length;
      drawPhrase(p, (i) => t >= (CUT + (SORT * (i + 0.5)) / n) * s, (i) => clamp((t - arrival.fly(i)) / FLY));
      p.cuts.forEach((c, i) => { // the box round each slice, as it is cut
        if (t < (CUT * s * (i + 1)) / (n + 1)) return;
        const x0 = sliceX(p, c.t), x1 = sliceX(p, i + 1 < n ? p.cuts[i + 1].t : p.duration) - 2;
        g.globalAlpha = 0.9 - 0.6 * clamp((t - arrival.fly(i)) / FLY);
        g.strokeStyle = t >= (CUT + (SORT * (i + 0.5)) / n) * s ? COLOR[kind(c)] : '#A3ACBB'; g.lineWidth = 1.5;
        g.beginPath(); g.roundRect(x0, L.y + 4, Math.max(3, x1 - x0), L.h - 8, 5); g.stroke();
      });
    } else if (st.open) {
      const n = laneBars(), from = n - levels.length;
      for (let i = 0; i < n; i++) bar(i, i < from ? 0 : levels[i - from], st.hot ? '#FF9A8C' : '#A3ACBB', i < from ? 0.35 : 0.9);
    } else if (last && st.bank.includes(last)) drawPhrase(last, () => true, () => 0.6);
    else for (let i = 0, n = laneBars(); i < n; i++) bar(i, 0, '#3A4254', 1);
    if (!st.open) levels.length = 0;
  }

  // ---------- the ring ----------
  function drawRing(st, now) {
    const { cx, cy, R } = geo, bank = st.bank, t = st.t;
    g.globalAlpha = 1; g.lineWidth = 1;
    if (!bank.length) { // nothing yet: the places the first slices will take
      g.strokeStyle = '#2A313E'; g.setLineDash([2, 6]); g.beginPath(); g.arc(cx, cy, R, 0, 7); g.stroke();
      g.strokeStyle = '#3A4254'; g.lineWidth = 1.5; g.setLineDash([3, 3]);
      for (let i = 0; i < 6; i++) { const p = xy({ a: -Math.PI / 2 + i * 0.37, r: R }); g.beginPath(); g.arc(p.x, p.y, 7.5, 0, 7); g.stroke(); }
      g.setLineDash([]);
      return;
    }
    g.strokeStyle = '#222834';
    for (const r of rings === 1 ? [R] : rings === 2 ? [R - 9, R + 9] : [R - 9, R + 3, R + 15]) { g.beginPath(); g.arc(cx, cy, r, 0, 7); g.stroke(); }
    const quick = still();
    for (const p of bank) for (const c of p.cuts) { // dots slide to their new places when the bank changes
      if (!c.at || quick) c.at = { ...c.to };
      else { c.at.a += (c.to.a - c.at.a) * 0.25; c.at.r += (c.to.r - c.at.r) * 0.25; }
    }
    if (rings === 1 && bank.length <= 12) { // a bracket and a number for each recording
      g.font = '600 11px Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      for (const p of bank) {
        if (p.cuts.some((c) => c.born == null || c.born > now)) continue;
        const a0 = p.cuts[0].at.a - (dot + 2) / R, a1 = p.cuts[p.cuts.length - 1].at.a + (dot + 2) / R, out = dot + 7;
        g.globalAlpha = 1; g.strokeStyle = '#3A4254'; g.lineWidth = 2; g.lineCap = 'round';
        g.beginPath(); g.arc(cx, cy, R + out, a0, a1); g.stroke();
        const at = xy({ a: (a0 + a1) / 2, r: R }, out + 11);
        g.fillStyle = '#A3ACBB'; g.fillText(p.id, at.x, at.y);
      }
    }
    // what is sounding: the newest note of each slice
    const on = new Map();
    for (let i = lit.length - 1; i >= 0; i--) {
      const e = lit[i];
      if (t > e.end + 0.8) { lit.splice(i, 1); continue; }
      if (e.when > t) continue;
      const was = on.get(e.cut);
      if (t < e.end && (!was || e.when > was.when)) on.set(e.cut, e);
      const c = e.cut, age = t - e.when;
      if (!c.at || c.phrase.gone) continue;
      if (e.echo && age > 0.03 && age < 0.5) for (let j = 0; j < 3; j++) { // an echo: a trail, fading as it goes
        disc(xy({ a: c.at.a + ((age / 0.5) * (j + 1) * dot * 1.7 + dot) / c.at.r, r: c.at.r }), dot * (0.7 - 0.17 * j), COLOR[kind(c)], (1 - age / 0.5) * (0.55 - 0.15 * j));
      }
      if (e.verb) { const fade = t < e.end ? 1 : 1 - (t - e.end) / 0.8; if (fade > 0) disc(xy(c.at), dot * 3.2 + 2, COLOR[kind(c)], 0.2 * fade); } // the hall: a glow
    }
    if (st.aud) for (const c of st.aud.p.cuts) { const a = st.aud.t - c.t; if (a >= 0 && a < c.dur) on.set(c, { when: 0, shift: 0 }); }
    for (const p of bank) for (const c of p.cuts) {
      if (c.born == null) c.born = 0; // one that was here before the picture was (a test, or an old page)
      if (c.born > now) continue; // still on its way down from the lane
      const colour = COLOR[kind(c)], e = on.get(c), since = (now - c.born) / 450;
      if (since < 1) hoop(xy(c.at), dot + 2 + since * 14, colour, 0.8 * (1 - since)); // just landed
      if (!e) { disc(xy(c.at), dot, colour, st.used.has(c) ? 1 : 0.36); continue; }
      const big = Math.max(dot * 1.45, dot + 2), out = e.shift ? Math.sign(e.shift) * Math.max(0.6, Math.min(1.3, Math.abs(e.shift) / 9)) * (dot + 2) : 0, at = xy(c.at, out);
      if (e.long) { // a held note: stretched along the ring
        const reach = (dot * 1.2 + 2) / c.at.r;
        g.globalAlpha = 1; g.strokeStyle = colour; g.lineWidth = big * 2; g.lineCap = 'round';
        g.beginPath(); g.arc(cx, cy, c.at.r + out, c.at.a - reach, c.at.a + reach); g.stroke();
      } else disc(at, big, colour);
      if (e.thick) hoop(at, big + 3.5, colour, 1, 2.5);
      else if (!e.verb && !e.long) hoop(at, big + 3 + clamp((t - e.when) / 0.15) * 3, colour, 0.6 * (1 - clamp((t - e.when) / 0.3) * 0.6));
    }
    if (picked && now < picked.until && picked.cut.at) hoop(xy(picked.cut.at), dot + 4.5, '#EEF1F6', 1, 2);
    if (arrival) { // slices on their way from the lane to their places
      const p = arrival.p, tt = (now - arrival.t0) / 1000, L = geo.lane;
      p.cuts.forEach((c, i) => {
        const f = clamp((tt - arrival.fly(i)) / FLY);
        if (f <= 0 || c.born <= now) return;
        if (f >= 1) { c.born = now; return; }
        const e = f * f * (3 - 2 * f), x0 = sliceX(p, c.t), x1 = sliceX(p, i + 1 < p.cuts.length ? p.cuts[i + 1].t : p.duration), to = xy(c.to);
        disc({ x: (x0 + x1) / 2 + (to.x - (x0 + x1) / 2) * e, y: L.y + L.h / 2 + (to.y - L.y - L.h / 2) * e }, clamp((x1 - x0) / 2, 4, 11) * (1 - e) + dot * e, COLOR[kind(c)]);
      });
      if (tt > arrival.end) { last = p; arrival = null; }
    }
    g.globalAlpha = 1;
  }

  return {
    kind,
    // A slice is about to sound (times are the audio clock's).
    note(e) {
      lit.push({ ...e, end: e.when + Math.max(0.09, e.dur), long: !e.drum && e.dur >= 0.3 });
      if (lit.length > 256) lit.shift();
    },
    // Is this part sounding at `t`?
    partLit(track, t) { return lit.some((e) => e.track === track && e.when <= t && t < Math.max(e.end, e.when + 0.11)); },
    // A recording has just gone into the bank: show it being cut, sorted and put away.
    arrive(p, slow = false) {
      const now = performance.now();
      if (arrival) { for (const c of arrival.p.cuts) c.born = Math.min(c.born, now); last = arrival.p; arrival = null; }
      if (still() || !canvas.clientWidth) { for (const c of p.cuts) c.born = now; last = p; return; }
      const n = p.cuts.length, s = slow ? 1.7 : 1, gap = Math.min(0.12, 0.7 / n);
      for (const c of p.cuts) c.born = Infinity;
      arrival = { p, t0: now, s, fly: (i) => (CUT + SORT) * s + i * gap, end: (CUT + SORT) * s + (n - 1) * gap + FLY + AFTER };
    },
    // What is happening to the arriving recording, in a few words; '' when nothing is.
    caption() {
      if (!arrival) return '';
      const t = (performance.now() - arrival.t0) / 1000, n = arrival.p.cuts.length;
      return t < CUT * arrival.s ? `Cut into ${n} slice${n === 1 ? '' : 's'}` : t < (CUT + SORT) * arrival.s ? 'Sorted by kind' : 'Kept in the bank';
    },
    // The slice drawn nearest to this point of the canvas, if one is close.
    at(x, y) {
      if (!geo) return null;
      let best = null, d = Math.max(18, dot + 10);
      return (this.bank || []).flatMap((p) => p.cuts).reduce((b, c) => { if (!c.at) return b; const p = xy(c.at), dd = Math.hypot(p.x - x, p.y - y); if (dd < d) { d = dd; return c; } return b; }, best);
    },
    pick(cut) { picked = { cut, until: performance.now() + 1600 }; },
    // st: { bank, used (the slices the band is using), t (the audio clock, as heard), open, hot, level (0 to 1), aud ({ p, t }: a recording being heard on its own) }
    draw(st) {
      if (!measure()) return;
      this.bank = st.bank;
      const now = performance.now();
      g.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
      g.clearRect(0, 0, geo.w, geo.h);
      place(st.bank);
      drawLane(st, now);
      drawRing(st, now);
    },
  };
}
