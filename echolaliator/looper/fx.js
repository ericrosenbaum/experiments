// The looper's effects, made once and shared by every sound:
//
//   dry     where sounds go (through a high-pass that is normally wide open,
//           and closes from the bottom during a build-up)
//   echo    a delay that feeds back through a dull filter; its time can wobble
//   verb    a hall (a convolver; only made the first time something asks for it,
//           which is the first time the Ambient style plays)
//   drive   distortion and a slow flanger, for the bass
//
// A sound is sent to `dry` or `drive`, and to `echo` and `verb` by amounts
// (see io.play in shared/audio-io.js).
export function createFx(ctx, out) {
  const fx = {}, gain = (v) => { const g = ctx.createGain(); g.gain.value = v; return g; };
  const filter = (type, hz, q = 0.7) => { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = hz; f.Q.value = q; return f; };
  const sweep = filter('highpass', 10, 0.8);
  fx.dry = gain(1);
  fx.dry.connect(sweep).connect(out);

  // echo
  const delay = ctx.createDelay(2.5), back = gain(0.4), dull = filter('lowpass', 2200), thin = filter('highpass', 350), wet = gain(0.6);
  fx.echo = gain(1);
  fx.echo.connect(delay).connect(dull).connect(thin);
  thin.connect(back).connect(delay);
  thin.connect(wet).connect(sweep);
  const wob = ctx.createOscillator(), wobble = gain(0);
  wob.frequency.value = 0.31;
  wob.connect(wobble).connect(delay.delayTime);
  wob.start();
  delay.delayTime.value = 0.45;
  fx.setEcho = ({ time, feedback, level, wobble: w = 0 }, at = ctx.currentTime) => {
    delay.delayTime.setTargetAtTime(Math.min(2.4, time), at, 0.05);
    back.gain.setTargetAtTime(feedback, at, 0.05);
    wet.gain.setTargetAtTime(level, at, 0.05);
    wobble.gain.setTargetAtTime(w, at, 0.05);
  };

  // drive: a soft clipper, then a copy of itself a few milliseconds late, the lateness drifting
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(3 * (i / (curve.length - 1) * 2 - 1));
  const shaper = ctx.createWaveShaper(), post = gain(0.55), tone = filter('lowpass', 5200);
  shaper.curve = curve;
  fx.drive = gain(1.6);
  fx.drive.connect(shaper).connect(post).connect(tone).connect(fx.dry);
  const fl = ctx.createDelay(0.05), flBack = gain(0.45), flWet = gain(0.5), flLfo = ctx.createOscillator(), flDepth = gain(0.0028);
  fl.delayTime.value = 0.004;
  flLfo.frequency.value = 0.19;
  flLfo.connect(flDepth).connect(fl.delayTime);
  flLfo.start();
  tone.connect(fl).connect(flWet).connect(fx.dry);
  fl.connect(flBack).connect(fl);

  // verb
  let hall = null;
  Object.defineProperty(fx, 'verb', { get() {
    if (!hall) {
      const sr = ctx.sampleRate, n = Math.round(1.8 * sr), ir = ctx.createBuffer(1, n, sr); // one channel and not long: a convolver's cost goes with both
      let seed = 99;
      const noise = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 31) - 1;
      {
        const x = ir.getChannelData(0);
        let lp = 0;
        for (let i = 0; i < n; i++) { // noise dying away, getting duller as it goes
          const t = i / sr;
          lp += (noise() - lp) * (0.75 * Math.exp(-t * 1.4) + 0.06);
          x[i] = lp * Math.exp(-t * 3.2) * Math.min(1, t / 0.006);
        }
      }
      const conv = ctx.createConvolver();
      conv.buffer = ir;
      hall = gain(1);
      hall.connect(conv).connect(gain(0.5)).connect(sweep);
    }
    return hall;
  } });

  // a build-up: the bottom of the sound is taken away, more and more, then given back all at once
  fx.rise = (from, to, hz = 1600) => {
    const f = sweep.frequency;
    f.cancelScheduledValues(from);
    f.setValueAtTime(20, from);
    f.exponentialRampToValueAtTime(hz, to);
    f.setValueAtTime(10, to);
  };
  fx.settle = (at = ctx.currentTime) => { sweep.frequency.cancelScheduledValues(at); sweep.frequency.setTargetAtTime(10, at, 0.02); };
  return fx;
}
