// End-to-end test of the looper, from sound in to sound out.
//
//   1. a recording is synthesised (a thump, noise, three notes, a click) and
//      fed in 512-sample chunks to the same function the microphone feeds
//   2. the looper cuts it up and starts its loop, with Math.random replaced
//      by a seeded generator
//   3. a fixed list of things happens at fixed steps: each event, a second
//      recording in a gap, changes, a shuffle, then each style in turn
//      (with a build and drop in the dubstep one)
//   4. the audio is rendered by an OfflineAudioContext
//
// What comes out is reduced to one line per second: how many sounds were
// started in it and a hash of exactly what they were (which piece, when, how
// long, how loud, what pitch), and the level and peak of the rendered audio.
// The starts must match expected.json exactly; the levels within a little
// (rendering differs slightly between browsers).
//
// Open harness.html to run it (add ?update to see the JSON to save), or run
// tools/looper-harness.mjs.
const SR = 48000, SECONDS = 170, SEED = 20261223;

// ---- a seeded Math.random, before anything else loads ----
let seed = SEED;
Math.random = () => { // mulberry32
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// ---- the recordings ----
let nseed = 7;
const noise = () => ((nseed = (nseed * 1664525 + 1013904223) >>> 0) / 2 ** 31) - 1;
function synth(seconds, parts) {
  const x = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < x.length; i++) x[i] = noise() * 0.0003; // the room
  for (const p of parts) {
    const n0 = Math.round(p.at * SR), n = Math.round(p.dur * SR);
    let lp = 0;
    for (let i = 0; i < n && n0 + i < x.length; i++) {
      const t = i / SR, env = Math.min(1, t / 0.004) * (p.decay ? Math.exp(-t / p.decay) : Math.min(1, (p.dur - t) / 0.03));
      let v;
      if (p.hz) {
        const f = p.hz * (1 + (p.vib || 0) * Math.sin(2 * Math.PI * 5.5 * t)) * (p.drop ? Math.exp(-t * p.drop) : 1);
        p.ph = (p.ph || 0) + (2 * Math.PI * f) / SR;
        v = Math.sin(p.ph) + (p.rich ? 0.5 * Math.sin(2 * p.ph) + 0.3 * Math.sin(3 * p.ph) + 0.15 * Math.sin(4 * p.ph) : 0);
      } else { const w = noise(); lp += (w - lp) * (p.dark || 1); v = p.dark ? lp * 3 : w; }
      x[n0 + i] += v * env * p.amp;
    }
  }
  return x;
}
const FIRST = synth(3.3, [
  { at: 0.10, dur: 0.30, hz: 90, drop: 6, decay: 0.07, amp: 0.7 }, // a thump
  { at: 0.55, dur: 0.12, decay: 0.03, amp: 0.4 }, // a burst of noise
  { at: 0.95, dur: 0.45, hz: 220, rich: true, amp: 0.25 }, // three sung notes
  { at: 1.50, dur: 0.32, hz: 277.18, rich: true, amp: 0.25 },
  { at: 1.92, dur: 0.55, hz: 329.63, rich: true, vib: 0.01, amp: 0.25 },
  { at: 2.65, dur: 0.05, decay: 0.008, amp: 0.6 }, // a click
  { at: 2.90, dur: 0.20, decay: 0.05, dark: 0.15, amp: 0.5 }, // a dull knock
]);
const SECOND = synth(1.3, [
  { at: 0.05, dur: 0.50, hz: 196, rich: true, amp: 0.3 },
  { at: 0.70, dur: 0.10, decay: 0.02, amp: 0.5 },
]);

// ---- the page the looper expects, and the looper ----
const ctx = new OfflineAudioContext(2, SR * SECONDS, SR);
window.LOOPER_HARNESS = { ctx };
const page = new DOMParser().parseFromString(await (await fetch('../index.html', { cache: 'reload' })).text(), 'text/html');
for (const s of page.querySelectorAll('script')) s.remove();
document.getElementById('app').append(...page.body.children);
const timing = {};
let t0 = performance.now();
await import('../looper.js');
const L = window.looper;

// every sound it starts, as it asks for it
const starts = [], ids = new Map();
const play = L.io.play;
L.io.play = (o) => {
  if (!ids.has(o.buffer)) ids.set(o.buffer, ids.size);
  const f = o.filter;
  starts.push([o.when, ids.get(o.buffer), o.offset || 0, o.dur ?? -1, o.gain ?? 1, o.rate ?? 1, o.scoop || 0, o.fall || 0, o.decay ? 1 : 0,
    o.att || 0, o.rel || 0, o.loop ? o.loop[0] : -1, o.loop ? o.loop[1] : -1, o.layers ? o.layers.length : 1, f ? f.freq : 0, f && f.lfo ? f.lfo.hz : 0, (o.sends || []).reduce((a, x) => a + x[1], 0)]);
  return play(o);
};

// ---- the first recording, through the microphone's door ----
await L.listen(true);
Object.assign(L.S, { events: 0, fills: 0, gaps: 0, evolve: 0 }); // only what is listed below happens
function feed(x, at) {
  const pad = new Float32Array(x.length + SR * 2); // and silence after it, so it is taken to be over
  pad.set(x);
  for (let i = 0; i + 512 <= pad.length; i += 512) L.feed(pad.subarray(i, i + 512).slice(), at + i / SR);
}
t0 = performance.now();
feed(FIRST, 0);
timing.firstRecordingMs = Math.round(performance.now() - t0);
if (L.bank.length !== 1) throw new Error('the first recording was not taken');
const first = L.bank[0];

// ---- the sequence: what happens at which step ----
const steps = L.steps, loop = (k) => k * steps;
const say = [], todo = [], marks = [];
const on = (step, fn) => todo.push({ step, fn });
const run = (name, ...args) => () => { const no = L.events[name](...args); say.push(`${L.step}: ${name}${no ? ' (refused: ' + no + ')' : ''}`); };
const groove = () => document.querySelector('#events [data-id=groove]').click();
let gap = false;
on(loop(2), run('fill', false));
on(loop(3) + 5, run('breakdown', true));
on(loop(5), groove);
on(loop(5) + 9, run('dropout', true));
on(loop(6), groove); on(loop(6), run('solo', true));
on(loop(7), run('wild', true));
on(loop(8), run('sample', true));
on(loop(9), groove); on(loop(9), run('stoptime', false));
on(loop(9), () => { gap = true; }); // a second recording, in the gap it leaves (see drive)
on(loop(12), groove); on(loop(12), () => L.change());
on(loop(13), () => L.change());
on(loop(14), run('bridge', true));
on(loop(15), groove); on(loop(15), () => L.shuffle());
on(loop(16), groove); on(loop(16), run('fill', true));
on(loop(17), groove);
// each style in turn; the tempo changes with it
let at = loop(17);
const style = (id, loops) => {
  on(at, groove);
  on(at, () => { L.setStyle(L.STYLES.find((x) => x.id === id)); marks.push([id, +L.nextTime.toFixed(3)]); });
  at += loop(loops);
};
style('dubstep', 5); on(at - loop(4), groove); on(at - loop(4), run('drop', true));
style('dub', 3);
style('ambient', 3);
style('minimal', 4); on(at - loop(1), () => L.change()); on(at - loop(1) + 16, () => L.change());
style('electro', 1);
const END = at;
let endTime = 0;
on(END, groove);
on(END, () => { endTime = L.nextTime; marks.push(['end', +endTime.toFixed(3)]); });

// ---- render it, scheduling a little ahead of the audio as the page does ----
todo.forEach((x, i) => { x.i = i; });
todo.sort((x, y) => x.step - y.step || x.i - y.i);
let spent = 0;
function drive(now) {
  const t = performance.now();
  while (L.nextTime < now + 0.12 && L.step <= END) {
    while (todo.length && todo[0].step <= L.step) todo.shift().fn();
    if (gap && L.hearing) { gap = false; feed(SECOND, L.hearing.t0 + 0.05); if (L.bank.length !== 2) throw new Error('the recording in the gap was not taken'); }
    L.tick();
  }
  spent += performance.now() - t;
}
const STEP = 0.1;
const wall = [];
const hold = (time) => ctx.suspend(time).then(() => { wall.push([time, performance.now() - spent]); drive(time); if (time + STEP < SECONDS) hold(Math.round((time + STEP) * 10) / 10); ctx.resume(); });
drive(0);
hold(STEP);
t0 = performance.now();
const audio = await ctx.startRendering();
timing.renderMs = Math.round(performance.now() - t0);
timing.schedulingMs = Math.round(spent);
// how hard the audio is to render in each style: milliseconds of work for each second of sound
const cost = (from, to) => { const w = wall.filter((x) => x[0] >= from && x[0] <= to); return w.length > 1 ? +((w[w.length - 1][1] - w[0][1]) / (w[w.length - 1][0] - w[0][0])).toFixed(1) : 0; };
timing.renderMsPerSecond = Object.fromEntries([['electro', 0], ...marks].slice(0, -1).map((mk, i, all) => [mk[0] + (i === all.length - 1 ? ' again' : ''), cost(mk[1], (marks[i] || marks[marks.length - 1])[1])]));
if (!endTime) throw new Error('the sequence is longer than the render');
const secs = Math.ceil(endTime);
const a = audio.getChannelData(0), b = audio.getChannelData(1);
const hash = (h, v) => { const s = (Math.round(v * 1e5) / 1e5).toFixed(5); for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h; };
const rows = [];
for (let s = 0; s < secs; s++) {
  let h = 2166136261, n = 0, sum = 0, peak = 0;
  for (const st of starts) if (Math.floor(st[0]) === s) { n++; for (const v of st) h = hash(h, v); }
  for (let i = s * SR; i < (s + 1) * SR; i++) { const v = (a[i] + b[i]) / 2; sum += v * v; peak = Math.max(peak, Math.abs(a[i]), Math.abs(b[i])); }
  rows.push([n, (h >>> 0).toString(16), +Math.sqrt(sum / SR).toFixed(4), +peak.toFixed(4)]);
}
// how many sounds are going at once, at most
const edges = starts.flatMap((st) => [[st[0], 1], [st[0] + Math.max(0.02, st[3]), -1]]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
let voices = 0, most = 0;
for (const e of edges) { voices += e[1]; most = Math.max(most, voices); }
const result = {
  seed: SEED, sampleRate: SR, bpm: L.S.bpm, steps, seconds: secs,
  first: { duration: +first.duration.toFixed(4), cuts: first.cuts.map((c) => [+c.t.toFixed(4), c.pitch == null ? null : +c.pitch.toFixed(2)]) },
  second: { duration: +L.bank[1].duration.toFixed(4), cuts: L.bank[1].cuts.length },
  sounds: starts.length, mostAtOnce: most, marks, rows,
};

// ---- compare ----
const problems = [];
let expected = null;
try { expected = await (await fetch('expected.json', { cache: 'reload' })).json(); } catch {}
if (!expected) problems.push('there is no expected.json to compare with');
else {
  for (const k of ['seed', 'sampleRate', 'bpm', 'steps', 'seconds', 'sounds', 'mostAtOnce']) if (expected[k] !== result[k]) problems.push(`${k}: expected ${expected[k]}, got ${result[k]}`);
  if (JSON.stringify(expected.marks) !== JSON.stringify(result.marks)) problems.push('the styles started at different times');
  if (JSON.stringify(expected.first) !== JSON.stringify(result.first)) problems.push('the first recording was cut up differently');
  if (JSON.stringify(expected.second) !== JSON.stringify(result.second)) problems.push('the second recording was cut up differently');
  for (let s = 0; s < Math.max(rows.length, expected.rows.length); s++) {
    const e = expected.rows[s], r = rows[s];
    if (!e || !r) { problems.push(`second ${s}: missing`); continue; }
    if (e[0] !== r[0] || e[1] !== r[1]) problems.push(`second ${s}: the sounds started differ (expected ${e[0]} sounds ${e[1]}, got ${r[0]} sounds ${r[1]})`);
    else if (Math.abs(e[2] - r[2]) > Math.max(0.003, 0.03 * e[2]) || Math.abs(e[3] - r[3]) > Math.max(0.01, 0.06 * e[3])) problems.push(`second ${s}: the audio differs (expected level ${e[2]} peak ${e[3]}, got level ${r[2]} peak ${r[3]})`);
  }
}
const pass = problems.length === 0;
document.getElementById('verdict').textContent = pass ? 'Pass: the output matches expected.json.' : `Fail: ${problems.length} difference${problems.length === 1 ? '' : 's'}.`;
document.getElementById('verdict').className = pass ? 'pass' : 'fail';
document.getElementById('out').textContent = [...problems.slice(0, 40), '', 'timing (ms): ' + JSON.stringify(timing), 'sequence: ' + say.join(', '), '', new URLSearchParams(location.search).has('update') ? JSON.stringify(result) : `${result.sounds} sounds started, at most ${most} at once, ${secs} seconds rendered`].join('\n');
window.harness = { pass, problems, result, timing, starts, audio };

// ---- and to hear it ----
let ac = null, src = null;
document.getElementById('listen').disabled = false;
document.getElementById('listen').onclick = () => {
  ac = ac || new AudioContext();
  if (src) src.stop();
  src = ac.createBufferSource();
  src.buffer = audio;
  src.connect(ac.destination);
  src.start();
  document.getElementById('stop').disabled = false;
};
document.getElementById('stop').onclick = () => { if (src) src.stop(); };
