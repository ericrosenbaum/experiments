// Diagrams for about.html, drawn as SVG. Each <figure data-d="name"> gets the drawing of that name.
// Everything is laid out 360 units wide so the lettering stays readable on a phone.
const C = { kick: '#FF8A65', snare: '#6FB1FF', hat: '#FFD479', bass: '#C79BFF', chord: '#7ED6A5', lead: '#FF7EB6', dim: '#A3ACBB', line: '#3A4254', text: '#EEF1F6', well: '#262C38', panel: '#1C212B', accent: '#FFD479', live: '#4FD08A', warn: '#FF9A8C' };
const W = 360;
const t = (x, y, s, o = {}) => `<text x="${x}" y="${y}" font-size="${o.size || 10.5}" fill="${o.fill || C.dim}" text-anchor="${o.anchor || 'start'}"${o.bold ? ' font-weight="600"' : ''}>${s}</text>`;
const line = (x1, y1, x2, y2, o = {}) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${o.stroke || C.line}" stroke-width="${o.w || 1}"${o.dash ? ` stroke-dasharray="${o.dash}"` : ''}/>`;
const rect = (x, y, w, h, o = {}) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${o.r ?? 3}" fill="${o.fill || 'none'}"${o.stroke ? ` stroke="${o.stroke}"` : ''}${o.op != null ? ` fill-opacity="${o.op}"` : ''}${o.dash ? ` stroke-dasharray="${o.dash}"` : ''}/>`;
const box = (x, y, w, h, label, o = {}) => rect(x, y, w, h, { fill: o.fill || C.well, stroke: o.stroke || C.line, r: 6 })
  + t(x + w / 2, y + (o.sub ? h / 2 - 1 : h / 2 + 4), label, { anchor: 'middle', fill: o.color || C.text, bold: true, size: o.size || 10.5 })
  + (o.sub ? t(x + w / 2, y + h / 2 + 11, o.sub, { anchor: 'middle', size: 9 }) : '');
const arrow = (x1, y1, x2, y2, o = {}) => {
  const a = Math.atan2(y2 - y1, x2 - x1), s = 5, c = o.stroke || C.dim;
  return line(x1, y1, x2, y2, { stroke: c, w: 1.2, dash: o.dash })
    + `<path d="M${x2} ${y2} L${x2 - s * Math.cos(a - 0.45)} ${y2 - s * Math.sin(a - 0.45)} L${x2 - s * Math.cos(a + 0.45)} ${y2 - s * Math.sin(a + 0.45)} Z" fill="${c}"/>`;
};
// a curve of fn(0..1) -> 0..1 inside a box
const curve = (x, y, w, h, fn, o = {}) => {
  let d = '';
  for (let i = 0; i <= 120; i++) { const u = i / 120; d += `${i ? 'L' : 'M'}${(x + u * w).toFixed(1)} ${(y + h - Math.max(0, Math.min(1, fn(u))) * h).toFixed(1)}`; }
  return `<path d="${d}" fill="none" stroke="${o.stroke || C.accent}" stroke-width="${o.w || 1.8}"${o.dash ? ` stroke-dasharray="${o.dash}"` : ''}/>`;
};
const axes = (x, y, w, h, xl, yl) => line(x, y, x, y + h) + line(x, y + h, x + w, y + h) + (xl ? t(x + w, y + h + 13, xl, { anchor: 'end', size: 9.5 }) : '') + (yl ? t(x, y - 5, yl, { size: 9.5 }) : '');
// A step grid. rows: [name, colour, { step: loudness } or [steps]]; opts: steps, x, y, row height, labels for beats.
function grid(rows, o = {}) {
  const steps = o.steps || 16, x0 = o.x ?? 46, y0 = o.y ?? 14, cw = (W - x0 - 4) / steps, rh = o.rh || 15;
  let s = '';
  for (let b = 0; b < steps; b += 4) s += t(x0 + b * cw + 1, y0 - 4, o.beats ? o.beats(b) : (b % 16) / 4 + 1, { size: 9 });
  rows.forEach(([name, col, cells], r) => {
    const y = y0 + r * rh, at = Array.isArray(cells) ? Object.fromEntries(cells.map((c) => [c, 0.8])) : cells;
    s += t(x0 - 5, y + rh / 2 + 3, name, { anchor: 'end', size: 9.5 });
    for (let i = 0; i < steps; i++) s += rect(x0 + i * cw + 0.6, y + 1, cw - 1.2, rh - 2, { fill: i % 4 === 0 ? '#2E3644' : C.well, r: 2 });
    for (let i = 0; i < steps; i++) {
      const v = at[i], len = Array.isArray(v) ? v[1] : 1, vv = Array.isArray(v) ? v[0] : v;
      if (vv) s += rect(x0 + i * cw + 0.6, y + 1, cw * len - 1.2, rh - 2, { fill: C.panel, r: 2 }) + rect(x0 + i * cw + 0.6, y + 1, cw * len - 1.2, rh - 2, { fill: col, op: 0.25 + 0.75 * vv, r: 2 });
    }
  });
  return [y0 + rows.length * rh + 4, s];
}
const D = {};

D.path = () => [150, box(8, 8, 62, 30, 'Mic') + arrow(70, 23, 86, 23) + box(86, 8, 62, 30, 'Gate', { sub: 'floor + 10 dB' }) + arrow(148, 23, 164, 23)
  + box(164, 8, 82, 30, 'Analyse + slice', { sub: 'onsets, pitch, timbre' }) + arrow(246, 23, 262, 23) + box(262, 8, 90, 30, 'Cast', { sub: '6 parts × slices' })
  + arrow(307, 38, 307, 60) + box(232, 60, 120, 32, 'Step sequencer', { sub: '16ths, 1–2 bars, 6 tracks' })
  + box(8, 60, 196, 32, 'Generators', { sub: 'patterns · chords · voicings · events · styles' }) + arrow(204, 76, 232, 76)
  + arrow(292, 92, 292, 112) + box(232, 112, 120, 30, 'Sampler voices', { sub: 'resample, envelope, filter' })
  + arrow(232, 127, 204, 127) + box(118, 112, 86, 30, 'Sends + bus', { sub: 'echo, hall, drive' }) + arrow(118, 127, 98, 127) + box(8, 112, 90, 30, 'Limiter → out', { sub: '−8 dB, 12:1' })];

D.gate = () => {
  const x = 30, y = 14, w = 318, h = 96, lv = (u) => {
    const noise = 0.2 + 0.015 * Math.sin(u * 90) + 0.01 * Math.sin(u * 37);
    const a = u > 0.2 && u < 0.36 ? 0.6 * Math.exp(-(u - 0.2) * 14) + 0.25 : 0, b = u > 0.42 && u < 0.6 ? 0.55 * Math.exp(-(u - 0.42) * 9) + 0.2 : 0;
    return Math.max(noise, noise + a, noise + b);
  };
  return [140, axes(x, y, w, h, '', 'level (dB)') + rect(x + 0.185 * w, y, 0.015 * w, h, { fill: C.live, op: 0.35, r: 0 }) + rect(x + 0.2 * w, y, 0.4 * w, h, { fill: C.live, op: 0.12, r: 0 })
    + rect(x + 0.6 * w, y, 0.2 * w, h, { fill: C.accent, op: 0.1, r: 0 })
    + line(x, y + h * 0.8, x + w, y + h * 0.8, { dash: '2 3', stroke: C.dim }) + t(x + w - 2, y + h * 0.8 + 11, 'noise floor (tracked)', { anchor: 'end', size: 9 })
    + line(x, y + h * 0.58, x + w, y + h * 0.58, { stroke: C.warn }) + t(x + 4, y + h * 0.58 - 4, 'threshold = floor + 10 dB', { size: 9, fill: C.warn })
    + curve(x, y, w, h, lv, { stroke: C.text, w: 1.4 })
    + t(x + 0.4 * w, y + 12, 'recording', { anchor: 'middle', fill: C.live, size: 9.5 }) + t(x + 0.7 * w, y + 12, 'pause', { anchor: 'middle', fill: C.accent, size: 9.5 })
    + t(x + 0.17 * w, y + h + 13, '40 ms pre-roll', { anchor: 'middle', size: 9 }) + t(x + 0.7 * w, y + 24, '0.6–1.2 s', { anchor: 'middle', size: 9 })
    + line(x + 0.8 * w, y, x + 0.8 * w, y + h, { stroke: C.accent, dash: '3 2' }) + t(x + w, y + h + 13, 'end; trailing silence trimmed', { size: 9, anchor: 'end' })];
};

D.windows = () => {
  const x = 46, cw = (W - x - 4) / 32, y = 22;
  let s = t(x, 12, 'bar 1', { size: 9 }) + t(x + 16 * cw, 12, 'bar 2: stop-time', { size: 9 });
  s += t(x - 5, y + 11, 'band', { anchor: 'end', size: 9.5 }) + t(x - 5, y + 33, 'mic', { anchor: 'end', size: 9.5 });
  for (let i = 0; i < 32; i++) s += rect(x + i * cw + 0.5, y, cw - 1, 16, { fill: i < 16 || i === 16 || i === 17 ? C.chord : C.well, op: i < 16 ? 0.55 : i < 18 ? 1 : 1, r: 2 });
  s += rect(x, y + 22, 32 * cw, 16, { fill: C.well, r: 2 }) + rect(x + 18.6 * cw, y + 22, 13.4 * cw, 16, { fill: C.live, op: 0.75, r: 2 });
  s += t(x + 16 * cw, y + 52, 'tutti hit', { size: 9 }) + t(x + 25 * cw, y + 34, 'gate open', { anchor: 'middle', size: 9, fill: '#0B1A12', bold: true });
  s += line(x + 17 * cw, y + 18, x + 18.6 * cw, y + 22, { stroke: C.dim }) + t(W - 4, y + 65, 'opens after output + input latency + 0.1 s + 1.5 steps', { size: 9, anchor: 'end' });
  return [94, s];
};

D.slice = () => {
  const x = 10, w = 340, mid = 52, cuts = [[0.03, 'onset', C.accent], [0.2, 'onset', C.accent], [0.33, 'level rise', C.kick], [0.47, 'note change', C.lead], [0.62, '0.35 s', C.dim], [0.77, '0.35 s', C.dim]];
  const env = (u) => {
    const seg = (a, d, k) => (u >= a ? k * Math.exp(-(u - a) * d) : 0);
    return Math.min(1, seg(0.03, 22, 0.9) + seg(0.2, 16, 0.7) + seg(0.33, 14, 0.8) + (u > 0.36 && u < 0.92 ? 0.42 + 0.05 * Math.sin(u * 40) : 0));
  };
  let d1 = '', d2 = '';
  for (let i = 0; i <= 170; i++) { const u = i / 170, a = env(u) * 30 * (0.75 + 0.25 * Math.sin(i * 1.9)); d1 += `${i ? 'L' : 'M'}${x + u * w} ${mid - a}`; d2 = `L${x + u * w} ${mid + a}` + d2; }
  let s = `<path d="${d1}${d2}Z" fill="${C.snare}" fill-opacity="0.45"/>` + line(x, mid, x + w, mid);
  cuts.forEach(([u, name, col], i) => { s += line(x + u * w, 12, x + u * w, 92, { stroke: col, w: 1.4 }) + t(x + u * w + 3, i % 2 ? 104 : 116, name, { size: 9, fill: col }); });
  s += line(x + 0.47 * w, 9, x + 0.92 * w, 9, { stroke: C.chord, w: 3 }) + t(x + 0.94 * w, 12, 'held', { size: 9, fill: C.chord });
  return [122, s];
};

D.cast = () => {
  const x = 34, y = 12, w = 220, h = 120;
  const dots = [[0.1, 0.15, C.kick, 'kick'], [0.16, 0.3, C.kick], [0.86, 0.5, C.hat, 'hat'], [0.92, 0.72, C.hat], [0.55, 0.9, C.snare, 'snare'], [0.7, 0.82, C.snare], [0.3, 0.1, C.bass, 'bass'], [0.4, 0.14, C.lead, 'melody'], [0.48, 0.08, C.chord, 'chords'], [0.5, 0.45, C.dim], [0.36, 0.55, C.dim], [0.64, 0.3, C.dim]];
  let s = axes(x, y, w, h, 'spectral centroid →', 'flatness ↑') + rect(x, y + h * 0.55, w * 0.25, h * 0.45, { fill: C.kick, op: 0.1 }) + rect(x + w * 0.75, y, w * 0.25, h, { fill: C.hat, op: 0.1 }) + rect(x, y, w, h * 0.25, { fill: C.snare, op: 0.1 });
  for (const [u, v, c, name] of dots) s += `<circle cx="${x + u * w}" cy="${y + h - v * h}" r="4" fill="${c}"/>` + (name ? t(x + u * w + 7, y + h - v * h + 3, name, { size: 9.5, fill: c }) : '');
  s += t(266, 26, 'Drums: by timbre', { fill: C.text, bold: true, size: 10 }) + t(266, 40, 'kick  darkest', { size: 9.5, fill: C.kick }) + t(266, 53, 'snare noisiest', { size: 9.5, fill: C.snare }) + t(266, 66, 'hat   brightest', { size: 9.5, fill: C.hat });
  s += t(266, 86, 'Pitched: by note', { fill: C.text, bold: true, size: 10 }) + t(266, 100, 'bass  lowest', { size: 9.5, fill: C.bass }) + t(266, 113, 'chords longest', { size: 9.5, fill: C.chord }) + t(266, 126, 'melody pitched', { size: 9.5, fill: C.lead }) + t(266, 137, '      + long', { size: 9.5, fill: C.lead });
  return [150, s];
};

D.fold = () => {
  const x = 20, w = 320, y = 46, sx = (st) => x + ((st + 7) / 14) * w;
  let s = rect(sx(-6), y - 14, sx(6) - sx(-6), 28, { fill: C.bass, op: 0.14 }) + rect(sx(-4), y - 14, sx(4) - sx(-4), 28, { fill: C.lead, op: 0.22 }) + rect(sx(-1), y - 14, sx(1) - sx(-1), 28, { fill: C.live, op: 0.5 });
  s += line(x, y, x + w, y, { stroke: C.dim });
  for (let st = -7; st <= 7; st++) s += line(sx(st), y - 4, sx(st), y + 4, { stroke: C.dim }) + (st % 2 === 0 || Math.abs(st) === 1 ? t(sx(st), y + 26, st > 0 ? '+' + st : st, { anchor: 'middle', size: 9 }) : '');
  s += `<circle cx="${sx(0)}" cy="${y}" r="4.5" fill="${C.text}"/>` + t(sx(0), y - 20, 'recorded pitch', { anchor: 'middle', size: 9.5, fill: C.text });
  s += t(sx(-6), 14, 'bass, chords: resampled anywhere within ± a tritone', { size: 9.5, fill: C.bass });
  s += t(x, y + 44, 'melody:', { size: 9.5, fill: C.text, bold: true }) + t(x + 44, y + 44, '±1: left unshifted', { size: 9.5, fill: C.live }) + t(x + 142, y + 44, '±2–4: resampled', { size: 9.5, fill: C.lead }) + t(x + 232, y + 44, '±5–6: unshifted', { size: 9.5 });
  s += t(x + w / 2, y + 60, 'semitones between the written note (folded by octaves) and the slice', { anchor: 'middle', size: 9 });
  return [112, s];
};

D.swing = () => {
  const x = 60, cw = 70, rows = [['straight', 0], ['16%', 0.16], ['33% (dub)', 0.33]];
  let s = '';
  rows.forEach(([name, sw], r) => {
    const y = 16 + r * 24;
    s += t(x - 6, y + 10, name, { anchor: 'end', size: 9.5 }) + line(x, y + 14, x + 4 * cw, y + 14);
    for (let i = 0; i < 4; i++) {
      const on = x + i * cw, off = on + cw / 2 * (1 + sw);
      s += rect(on, y, 5, 14, { fill: C.hat, r: 1 }) + rect(off, y + 4, 5, 10, { fill: C.hat, op: 0.6, r: 1 }) + (sw ? line(on + cw / 2 + 2, y + 2, on + cw / 2 + 2, y + 14, { dash: '1 2', stroke: C.dim }) : '');
    }
  });
  s += t(x, 96, '1', { size: 9 }) + t(x + cw / 2, 96, 'e', { size: 9 }) + t(x + cw, 96, '&amp;', { size: 9 }) + t(x + cw * 1.5, 96, 'a', { size: 9 }) + t(x + 2 * cw, 96, '2 …', { size: 9 });
  return [102, s];
};

D.velocity = () => {
  const x = 34, y = 14, w = 130, h = 90;
  let s = axes(x, y, w, h, 'written velocity', 'gain') + curve(x, y, w, h, (u) => u, { stroke: C.line, dash: '3 3', w: 1 }) + curve(x, y, w, h, (u) => u ** 1.6);
  for (const [v, name] of [[0.24, 'ghost'], [0.7, 'plain'], [0.95, 'accent']]) s += `<circle cx="${x + v * w}" cy="${y + h - v ** 1.6 * h}" r="3.5" fill="${C.text}"/>` + t(x + v * w + 6, y + h - v ** 1.6 * h + 10, name, { size: 9 });
  s += t(196, 30, 'gain = v', { fill: C.text, size: 11 }) + t(238, 25, '1.6', { fill: C.text, size: 8 });
  s += t(196, 50, 'v 0.24 → −20 dB', { size: 9.5 }) + t(196, 64, 'v 0.50 → −9.6 dB', { size: 9.5 }) + t(196, 78, 'v 0.70 → −5 dB', { size: 9.5 }) + t(196, 92, 'v 1.00 →  0 dB', { size: 9.5 });
  return [122, s];
};

D.shapes = () => {
  const shapes = [['fifth', [0, 4]], ['shell', [2, 6]], ['triad', [0, 2, 4]], ['sus', [0, 3, 4]], ['open', [0, 4, 9]], ['7th', [0, 2, 4, 6]], ['add9', [0, 2, 4, 8]], ['6th', [0, 2, 4, 5]], ['4ths', [0, 3, 6, 9]], ['9th', [0, 2, 4, 6, 8]], ['cluster', [0, 1, 2, 3]]];
  const x = 24, cw = (W - x - 6) / shapes.length, y = 10, rh = 8.5;
  let s = '';
  for (let d = 0; d <= 11; d++) s += line(x, y + (11 - d) * rh + rh / 2, W - 6, y + (11 - d) * rh + rh / 2, { stroke: d % 7 === 0 ? C.line : '#252B36' }) + (d % 2 === 0 ? t(x - 6, y + (11 - d) * rh + rh / 2 + 3, d, { anchor: 'end', size: 8.5 }) : '');
  shapes.forEach(([name, degs], i) => {
    for (const d of degs) s += rect(x + i * cw + 4, y + (11 - d) * rh + 1, cw - 8, rh - 2, { fill: C.chord, r: 2 });
    s += t(x + i * cw + cw / 2, y + 12 * rh + 12, name, { anchor: 'middle', size: 8.5 });
  });
  return [132, s];
};

D.lead = () => {
  const x = 30, w = 322, y = 12, h = 96, bw = w / 4;
  const run = [[0, 2, 1], [0.5, 3, 1], [1, 4, 1], [1.5, 5, 1], [2, 4, 1], [2.5, 2, 3]];
  let s = '';
  for (let i = 0; i < 4; i++) s += rect(x + i * bw, y, bw - 2, h, { fill: i % 2 ? C.well : '#232936', r: 3 });
  for (let d = 0; d <= 10; d += 2) s += line(x, y + h - (d / 10) * h, x + w, y + h - (d / 10) * h, { stroke: '#2B3240' });
  const note = (bar, beat, deg, len, col, lab) => rect(x + bar * bw + (beat / 4) * (bw - 2), y + h - ((deg + 1) / 11) * h, (len / 4) * (bw - 2) - 1.5, 7, { fill: col, r: 2 }) + (lab ? t(x + bar * bw + (beat / 4) * (bw - 2), y + h - ((deg + 1) / 11) * h - 3, lab, { size: 8.5, fill: col }) : '');
  // run, landing, sequence, side-slip, way home
  [[0, 2], [0.25, 3], [0.5, 4], [0.75, 5], [1, 6], [1.25, 7]].forEach(([b, d]) => { s += note(0, b, d, 0.25, C.lead); });
  s += note(0, 1.5, 9, 0.75, C.accent, 'land');
  [[0, 5], [0.25, 6], [0.5, 7], [0.75, 5], [1, 4], [1.25, 5], [1.5, 6], [1.75, 4], [2, 3], [2.25, 4], [2.5, 5], [2.75, 3]].forEach(([b, d]) => { s += note(1, b, d, 0.25, C.lead); });
  [[0, 4.5], [0.75, 4.5], [1.5, 4.5], [2.25, 6.5]].forEach(([b, d]) => { s += note(2, b, d, 0.25, C.warn); });
  s += note(3, 0, 4, 1.5, C.lead) + [[2.5, 3], [2.75, 2], [3, 1], [3.25, 0]].map(([b, d]) => note(3, b, d - 0.0, 0.25, C.lead)).join('');
  s += t(x + 4, y + h + 13, 'run', { size: 9 }) + t(x + bw + 4, y + h + 13, 'sequence ↓', { size: 9 }) + t(x + 2 * bw + 4, y + h + 13, 'stabs, outside', { size: 9, fill: C.warn }) + t(x + 3 * bw + 4, y + h + 13, 'long · home', { size: 9 });
  s += t(x - 5, y + h - 3, '1', { anchor: 'end', size: 9 }) + t(x - 5, y + 10, '8va', { anchor: 'end', size: 9 });
  return [128, s];
};

D.electro = () => grid([
  ['kick', C.kick, { 0: 1, 8: 0.88, 14: 0.66 }], ['snare', C.snare, { 4: 0.95, 12: 1, 7: 0.2, 9: 0.24, 15: 0.6 }],
  ['hat', C.hat, { 0: 0.9, 2: 0.3, 4: 0.3, 6: 0.9, 8: 0.35, 10: 0.9, 12: 0.9, 14: 0.3, 3: 0.9 }],
  ['bass', C.bass, { 0: [1, 3], 6: [0.78, 2], 8: [1, 3] }], ['chords', C.chord, { 0: [0.85, 2], 6: [0.55, 2] }], ['melody', C.lead, { 0: [0.92, 2], 3: [0.56, 1], 6: [0.74, 2], 10: [0.74, 2], 13: [0.56, 3] }],
]);

D.density = () => {
  const levels = [['Bare', 1, 1, 1], ['Sparser', 2, 2, 2], ['Sparse', 3, 3, 4], ['Medium', 4, 5, 8], ['Busy', 6, 8, 16]], x = 60, bw = 90, y = 20;
  let s = t(x + 0 * bw, 12, 'kick / bar', { size: 9 }) + t(x + bw, 12, 'melody / bar', { size: 9 }) + t(x + 2 * bw, 12, 'hats / bar', { size: 9 });
  levels.forEach(([name, k, m, hh], r) => {
    s += t(x - 8, y + r * 16 + 11, name, { anchor: 'end', size: 9.5, fill: r === 2 ? C.accent : C.dim });
    [[k, 6, C.kick], [m, 9, C.lead], [hh, 16, C.hat]].forEach(([v, max, col], c) => { s += rect(x + c * bw, y + r * 16 + 3, 78, 9, { fill: C.well, r: 2 }) + rect(x + c * bw, y + r * 16 + 3, 78 * v / max, 9, { fill: col, r: 2 }) + t(x + c * bw + 80, y + r * 16 + 11, '', {}); });
  });
  return [104, s];
};

D.form = () => {
  const x = 50, cw = (W - x - 6) / 12, y = 20, rh = 11, parts = ['kick', 'snare', 'hat', 'bass', 'chord', 'lead'];
  const on = { kick: () => true, snare: (l) => l < 3 || l >= 6, hat: (l) => l < 3 || l >= 7, bass: (l) => l < 3 || l >= 5, chord: (l) => l < 3 || l >= 8, lead: (l) => l < 3 || l >= 9 };
  let s = '';
  for (let l = 0; l < 12; l++) s += t(x + l * cw + cw / 2, y - 6, l + 1, { anchor: 'middle', size: 8.5 });
  parts.forEach((p, r) => { s += t(x - 5, y + r * rh + 9, p === 'chord' ? 'chords' : p === 'lead' ? 'melody' : p, { anchor: 'end', size: 9 }); for (let l = 0; l < 12; l++) s += rect(x + l * cw + 0.7, y + r * rh + 1, cw - 1.4, rh - 2, { fill: on[p](l) ? C[p] : C.well, op: on[p](l) ? (l === 2 ? 1 : 0.7) : 1, r: 2 }); });
  const yb = y + 6 * rh + 6;
  s += line(x + 3 * cw, yb, x + 5 * cw, yb, { stroke: C.accent, w: 2 }) + t(x + 3 * cw, yb + 12, 'hold: 2 loops', { size: 9, fill: C.accent }) + line(x + 5 * cw, yb, x + 9 * cw, yb, { stroke: C.live, w: 2 }) + t(x + 5.2 * cw, yb + 12, 'one part back per loop', { size: 9, fill: C.live });
  s += line(x + 2 * cw, yb, x + 3 * cw, yb, { stroke: C.dim, w: 2, dash: '2 2' }) + t(x, yb + 24, 'dotted: the pad’s lamp blinks for the last 4 beats', { size: 9 });
  return [126, s];
};

D.wub = () => {
  const x = 40, y = 14, w = 306, h = 76, segs = [[0, 0.25, 1], [0.25, 0.5, 2], [0.5, 0.75, 4], [0.75, 1, 3]];
  let s = axes(x, y, w, h, '', 'low-pass cutoff');
  s += t(x - 4, y + 6, '2.5k', { anchor: 'end', size: 8.5 }) + t(x - 4, y + h, '110', { anchor: 'end', size: 8.5 });
  for (const [a, b, n] of segs) s += curve(x + a * w, y, (b - a) * w, h, (u) => 0.5 - 0.5 * Math.cos(2 * Math.PI * n * u)) + line(x + a * w, y, x + a * w, y + h + 4, { stroke: C.line });
  ['1 per beat', '2 per beat', '4 per beat', 'triplets'].forEach((n, i) => { s += t(x + (i + 0.5) * w / 4, y + h + 14, n, { anchor: 'middle', size: 9 }); });
  s += t(x + w / 2, y + h + 28, 'each bass note picks its own rate; Q 7, sine LFO, 4.5 octaves', { anchor: 'middle', size: 9 });
  return [124, s];
};

D.thick = () => [96, box(8, 30, 60, 30, 'Slice', { sub: 'looped' })
  + arrow(68, 38, 96, 16) + arrow(68, 45, 96, 45) + arrow(68, 52, 96, 74)
  + box(96, 4, 78, 24, 'unison', { sub: 'gain 0.6' }) + box(96, 33, 78, 24, '−1193 cents', { sub: 'gain 0.6' }) + box(96, 62, 78, 24, '+11 cents', { sub: 'gain 0.4' })
  + arrow(174, 16, 196, 40) + arrow(174, 45, 196, 45) + arrow(174, 74, 196, 50)
  + box(196, 30, 52, 30, 'Wobble', { sub: 'LP, Q 7' }) + arrow(248, 45, 262, 45) + box(262, 30, 40, 30, 'tanh', { sub: '×1.6' }) + arrow(302, 45, 314, 45) + box(314, 30, 40, 30, 'Flange', { sub: '4 ms' })];

D.drop = () => {
  const x = 46, cw = (W - x - 4) / 48, y = 18, rh = 14;
  let s = t(x, 10, 'build: 2 bars', { size: 9 }) + t(x + 33 * cw, 10, 'drop: 2 loops', { size: 9, fill: C.accent });
  const row = (r, name, col, fn) => { s += t(x - 5, y + r * rh + 10, name, { anchor: 'end', size: 9 }); for (let i = 0; i < 48; i++) { const v = fn(i); s += rect(x + i * cw + 0.3, y + r * rh + 1, cw - 0.6, rh - 2, { fill: v ? col : C.well, op: v || 1, r: 1 }); } };
  row(0, 'snare', C.snare, (i) => (i >= 32 ? (i % 16 === 8 ? 1 : 0) : i >= 30 ? 0 : (i < 16 ? i % 4 === 0 : i < 24 ? i % 2 === 0 : true) ? 0.35 + 0.65 * i / 32 : 0));
  row(1, 'kick', C.kick, (i) => (i >= 32 ? (i % 16 === 0 || i % 16 === 10 ? 1 : 0) : i < 24 && i % 4 === 0 ? 0.9 : 0));
  row(2, 'melody', C.lead, (i) => (i >= 32 ? (i % 16 === 14 ? 0.9 : 0) : i < 30 && i % 2 === 0 ? 0.4 + 0.5 * i / 32 : 0));
  row(3, 'bass', C.bass, (i) => (i >= 32 ? 0.9 : 0));
  const yc = y + 4 * rh + 6, hc = 34;
  s += t(x - 5, yc + 10, 'high-', { anchor: 'end', size: 9 }) + t(x - 5, yc + 21, 'pass', { anchor: 'end', size: 9 }) + line(x, yc + hc, x + 48 * cw, yc + hc);
  s += curve(x, yc, 32 * cw, hc, (u) => Math.log(20 * 80 ** u / 20) / Math.log(80)) + line(x + 32 * cw, yc, x + 32 * cw, yc + hc, { stroke: C.accent, w: 1.8 }) + line(x + 32 * cw, yc + hc, x + 48 * cw, yc + hc, { stroke: C.accent, w: 1.8 });
  s += t(x + 2, yc + hc - 4, '20 Hz', { size: 8.5 }) + t(x + 32 * cw + 4, yc + 8, '1.6 kHz', { size: 8.5 });
  s += rect(x + 30 * cw, y, 2 * cw, 4 * rh, { stroke: C.warn, dash: '2 2', r: 1 }) + t(x + 32 * cw, yc + hc + 13, '2 steps of silence', { anchor: 'end', size: 9, fill: C.warn });
  s += t(x + 34 * cw, yc + hc + 13, 'wobble, dive', { size: 9, fill: C.bass });
  return [yc + hc + 20, s];
};

D.dubstep = () => grid([
  ['kick', C.kick, { 0: 1, 10: 0.8 }], ['snare', C.snare, { 8: [1, 3], 15: 0.4 }], ['hat', C.hat, { 2: 0.55, 6: 0.55, 10: 0.55, 14: 0.55 }],
  ['bass', C.bass, { 0: [1, 6], 6: [1, 2], 8: [1, 8] }], ['chords', C.chord, { 4: 0.6, 14: 0.6 }],
]);

D.dub = () => grid([
  ['kick', C.kick, { 8: [1, 3] }], ['rim', C.snare, { 8: [0.85, 2], 14: 0.35 }], ['hat', C.hat, { 0: 0.38, 2: 0.75, 4: 0.38, 6: 0.75, 8: 0.38, 10: 0.75, 12: 0.38, 14: 0.75 }],
  ['bass', C.bass, { 0: [1, 3], 3: [0.85, 1], 4: [0.85, 2], 6: [0.85, 2] }], ['skank', C.chord, { 4: 0.7, 5: 0.45, 12: 0.7, 13: 0.45 }], ['melody', C.lead, { 0: 0.9, 3: [0.7, 2] }],
]);

D.echo = () => [108, box(8, 34, 54, 28, 'Sends', { sub: 'per part' }) + arrow(62, 48, 84, 48)
  + box(84, 34, 84, 28, 'Delay', { sub: '3 steps × 0.985' }) + arrow(168, 48, 186, 48) + box(186, 34, 74, 28, 'Band-pass', { sub: '350 Hz – 2.2 kHz' }) + arrow(260, 48, 286, 48) + box(286, 34, 66, 28, 'Wet 0.9', { sub: 'to the bus' })
  + line(272, 48, 272, 86, { stroke: C.dim, w: 1.2 }) + line(272, 86, 126, 86, { stroke: C.dim, w: 1.2 }) + arrow(126, 86, 126, 62) + t(200, 100, 'feedback 0.62', { anchor: 'middle', size: 9.5, fill: C.accent })
  + box(84, 2, 84, 22, 'LFO 0.31 Hz', { size: 9.5 }) + arrow(126, 24, 126, 34) + t(174, 16, '± 6 ms on the delay time', { size: 9 })];

D.ambient = () => grid([
  ['kick', C.kick, { 0: [0.45, 4] }], ['snare', C.snare, { 3: [0.25, 2], 10: [0.3, 2] }], ['hat', C.hat, { 0: 0.3, 3: 0.2, 6: 0.38, 8: 0.22, 11: 0.34, 14: 0.18 }],
  ['bass', C.bass, { 0: [0.75, 16] }], ['chords', C.chord, { 0: [0.62, 16] }], ['melody', C.lead, { 0: [0.7, 5], 5: [0.7, 5], 10: [0.7, 6] }],
]);

D.shape = () => {
  const x = 34, y = 14, w = 250, h = 84, att = 0.3;
  const gain = (u) => (u < att ? u / att : u < 0.85 ? 1 - 0.45 * (u - att) / (0.85 - att) : 0.55 * (1 - (u - 0.85) / 0.15));
  const cut = (u) => { const top = att * 1.3; if (u < top) return 0.08 + 0.87 * (u / top) ** 0.8; if (u > 0.85) return 0.3; const f = (u - top) / (0.85 - top); return 0.95 - 0.65 * f + 0.11 * Math.sin(f * 9.5) * (1 - f * 0.3); };
  let s = axes(x, y, w, h, '', '') + rect(x + 0.85 * w, y, 0.15 * w, h, { fill: C.well, r: 0 }) + curve(x, y, w, h, gain, { stroke: C.chord }) + curve(x, y, w, h, cut, { stroke: C.accent, dash: '4 2' });
  s += t(x + att * w / 2, y + h + 13, 'swell: 35%', { anchor: 'middle', size: 9 }) + t(x + 0.58 * w, y + h + 13, 'sinks to 55%', { anchor: 'middle', size: 9 }) + t(x + 0.925 * w, y + h + 13, 'release', { anchor: 'middle', size: 9 });
  s += line(294, 26, 312, 26, { stroke: C.chord, w: 1.8 }) + t(316, 29, 'level', { size: 9.5 }) + line(294, 44, 312, 44, { stroke: C.accent, w: 1.8, dash: '4 2' }) + t(316, 47, 'cutoff', { size: 9.5 });
  s += t(292, 66, '320 Hz →', { size: 9 }) + t(292, 78, 'up to 4.1 kHz', { size: 9 }) + t(292, 90, '→ 650 Hz', { size: 9 });
  return [118, s];
};

D.grains = () => {
  const x = 10, w = 340;
  let s = t(x, 12, 'the held part of the slice (too short to loop as it is)', { size: 9.5 }) + rect(x, 18, 110, 20, { fill: C.snare, op: 0.5 });
  const src = [8, 34, 0, 21, 42, 13, 30, 4, 38, 17];
  let d = '';
  for (let k = 0; k < 10; k++) {
    const gx = x + k * (w / 10), gw = w / 5;
    s += `<path d="M${gx} 96 Q${gx + gw / 2} ${k % 2 ? 44 : 56} ${gx + gw} 96" fill="${k % 2 ? C.chord : C.lead}" fill-opacity="0.28" stroke="${k % 2 ? C.chord : C.lead}" stroke-width="1"/>`;
    if (k < 6) d += line(x + src[k] + 30, 38, gx + gw / 2, k % 2 ? 68 : 76, { stroke: C.dim, dash: '1 3' });
  }
  s += d + line(x, 96, x + w, 96) + t(x, 110, '↻ 1.2 s loop, a whole number of periods long', { size: 9.5, fill: C.accent }) + t(x, 123, 'grains of up to 240 ms, 50% overlap, all in phase', { size: 9.5 });
  return [130, s];
};

D.minimal = () => {
  const fig = [0, 2, 4, 5, 7], cols = ['#FF7EB6', '#FF9CC7', '#FFB8D6', '#E96AA4', '#C7578A'], x = 46, cw = (W - x - 4) / 32, y = 16;
  let s = '';
  for (let b = 0; b < 32; b += 4) s += t(x + b * cw + 1, y - 4, (b % 16) / 4 + 1, { size: 9 });
  [0, 1, 2].forEach((shift, r) => {
    s += t(x - 5, y + r * 20 + 12, r === 0 ? 'figure' : `slip ${shift}`, { anchor: 'end', size: 9.5 });
    for (let i = 0; i < 32; i++) {
      const k = (((i - shift) % 32) + 32) % 32 % 5, miss = r === 0 && (k === 1 || k === 3);
      s += rect(x + i * cw + 0.5, y + r * 20 + 1, cw - 1, 15, { fill: miss ? C.well : cols[k], op: miss ? 1 : k === 0 ? 1 : 0.7, r: 2 });
    }
  });
  s += t(x, y + 76, '5 notes against 16 steps: the accent keeps moving', { size: 9 });
  s += t(x, y + 89, 'top row: as it starts, with notes still missing', { size: 9 });
  return [112, s];
};

D.mix = () => [150, box(8, 8, 88, 26, 'Drums') + box(8, 40, 88, 26, 'Chords, melody') + box(8, 72, 88, 26, 'Bass')
  + arrow(96, 21, 214, 50) + arrow(96, 53, 214, 56) + arrow(96, 85, 118, 85) + box(118, 72, 74, 26, 'Drive', { sub: 'if the style asks' }) + arrow(192, 85, 214, 64)
  + box(214, 42, 50, 30, 'Dry bus') + arrow(264, 57, 276, 57) + box(276, 42, 78, 30, 'High-pass', { sub: 'sweeps in builds' })
  + arrow(315, 72, 315, 104) + box(276, 104, 78, 30, 'Limiter', { sub: '−8 dB, 12:1' })
  + arrow(44, 98, 44, 118, { dash: '3 2' }) + box(8, 118, 74, 26, 'Echo', { sub: 'tempo-synced' }) + box(118, 118, 74, 26, 'Hall', { sub: '1.8 s convolver' })
  + arrow(82, 131, 118, 131, { dash: '3 2' }) + arrow(192, 131, 239, 131) + arrow(239, 131, 239, 72) + t(50, 112, 'sends (per part, per note)', { size: 9 })];

D.limiter = () => {
  const x = 34, y = 12, w = 110, h = 96, th = 0.6;
  let s = axes(x, y, w, h, 'in (dB)', 'out (dB)') + curve(x, y, w, h, (u) => u, { stroke: C.line, dash: '3 3', w: 1 }) + curve(x, y, w, h, (u) => (u < th ? u : th + (u - th) / 12));
  s += line(x + th * w, y, x + th * w, y + h, { dash: '2 3' }) + t(x + th * w, y + h + 13, '−8', { anchor: 'middle', size: 9 });
  s += t(170, 26, 'threshold −8 dB, knee 6 dB', { size: 9.5 }) + t(170, 40, 'ratio 12:1', { size: 9.5 }) + t(170, 54, 'attack 2 ms, release 120 ms', { size: 9.5 }) + t(170, 74, 'There is no make-up gain: each slice', { size: 9.5 }) + t(170, 87, 'is normalised to a peak of 0.45', { size: 9.5 }) + t(170, 100, 'before it is mixed.', { size: 9.5 });
  return [126, s];
};

for (const f of document.querySelectorAll('figure[data-d]')) {
  const make = D[f.dataset.d];
  if (!make) continue;
  const [h, body] = make(), cap = f.querySelector('figcaption');
  f.insertAdjacentHTML('afterbegin', `<svg viewBox="0 0 ${W} ${h}" role="img" aria-label="${(cap ? cap.textContent : '').replace(/"/g, '&quot;')}" font-family="Inter, system-ui, sans-serif">${body}</svg>`);
}
