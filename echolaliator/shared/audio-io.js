// Audio in and out, shared by the chat and the looper: one AudioContext, the
// microphone (as time-stamped chunks), and a function that plays a piece of a
// buffer with a click-free envelope, a pitch shift and optional bends.
//
// iOS decides where sound goes from the page's audio session, and with the
// microphone open it tends to pick the earpiece. Without headphones we copy
// what browser video calls do there (echo cancellation on, playback through
// an <audio> element). Overrides for trying things on a real phone:
//   ?ec=0|1  ?out=el|ctx  ?session=auto|par
export const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// ctx: an audio context to use instead of making one (an OfflineAudioContext, for tests);
// then there is no microphone, and whoever made it feeds onChunk themselves.
export function createAudioIO({ headphones = false, onChunk, ctx: given = null }) {
  const Q = new URLSearchParams(location.search);
  const loud = IOS && !headphones && !given; // iOS, playing out of the loudspeaker
  const cfg = {
    ec: (Q.get('ec') ?? (loud ? '1' : '0')) === '1',
    el: (Q.get('out') ?? (loud ? 'el' : 'ctx')) === 'el',
    session: Q.get('session') === 'par' ? 'play-and-record' : 'auto',
  };
  const io = { ctx: null, master: null, sr: 48000, micOpen: false, cfg };
  const sounding = new Set();
  let outEl = null, micStream = null, micNode = null, busy = false;

  const setSession = (type) => {
    try { if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type; } catch {}
  };

  // Call from a tap or click: browsers only start audio on a user gesture.
  io.ensure = () => {
    if (!io.ctx) {
      const ctx = io.ctx = given || new AudioContext({ latencyHint: 'interactive' });
      io.sr = ctx.sampleRate;
      io.master = ctx.createGain();
      const limiter = ctx.createDynamicsCompressor(); // many layered slices must not clip
      Object.assign(limiter.threshold, { value: -8 });
      Object.assign(limiter.knee, { value: 6 });
      Object.assign(limiter.ratio, { value: 12 });
      Object.assign(limiter.attack, { value: 0.002 });
      Object.assign(limiter.release, { value: 0.12 });
      io.master.connect(limiter);
      if (cfg.el) {
        const out = ctx.createMediaStreamDestination();
        limiter.connect(out);
        outEl = new Audio();
        outEl.srcObject = out.stream;
        outEl.playsInline = true;
        io.fallback = () => { outEl = null; limiter.disconnect(); limiter.connect(ctx.destination); };
      } else limiter.connect(ctx.destination);
      // iOS interrupts the context when the audio session changes; pick it
      // back up on the next touch.
      const wake = () => {
        if (ctx.state !== 'running') ctx.resume().catch(() => {});
        if (outEl && outEl.paused) outEl.play().catch(() => {});
      };
      document.addEventListener('pointerdown', wake, true);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
    }
    if (!micStream && !busy) setSession('playback');
    if (!given) io.ctx.resume().catch(() => {});
    if (outEl && outEl.paused) outEl.play().catch(() => { if (outEl) io.fallback(); });
    return io.ctx;
  };

  io.openMic = async () => {
    if (given) { io.ensure(); io.micOpen = true; return; }
    if (micStream || busy) return;
    busy = true;
    try {
      const ctx = io.ensure();
      setSession(cfg.session);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: cfg.ec, noiseSuppression: false, autoGainControl: false } });
      if (!micNode) {
        await ctx.audioWorklet.addModule(new URL('./tap-worklet.js', import.meta.url));
        micNode = new AudioWorkletNode(ctx, 'tap');
        const mute = ctx.createGain();
        mute.gain.value = 0;
        micNode.connect(mute).connect(ctx.destination); // keeps the worklet running; silent
        micNode.port.onmessage = (e) => { if (io.micOpen) onChunk(e.data.buf, e.data.frame / io.sr); };
      }
      stream.source = ctx.createMediaStreamSource(stream);
      stream.source.connect(micNode);
      micStream = stream;
      io.micOpen = true;
      if (ctx.state !== 'running') await ctx.resume().catch(() => {}); // opening the microphone can interrupt it on iOS
    } finally { busy = false; }
  };
  io.closeMic = () => {
    io.micOpen = false;
    if (micStream) { micStream.source.disconnect(); micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
    setSession('playback');
  };

  // A first guess at the round trip: the time from scheduling a sound to that
  // sound arriving back in a microphone chunk (output delay + input delay).
  io.roundTripGuess = () => {
    const out = io.ctx.outputLatency || io.ctx.baseLatency || 0.02;
    let inp = 0.02;
    try { inp = micStream.getAudioTracks()[0].getSettings().latency || inp; } catch {}
    return Math.min(0.4, out + inp);
  };

  // Play `dur` seconds (as heard) of a buffer starting at `offset`.
  //   rate   playback speed; 2 ** (semitones / 12) shifts pitch
  //   scoop  start this many semitones away and slide to the note
  //   fall   slide this many semitones away over the end of the note
  //   decay  true for a percussive shape (fades all the way through)
  //   att, rel   fade-in and fade-out times in seconds
  //   loop   [start, end] in the buffer, in seconds: go round that stretch for as long as the note lasts
  //   layers [{ cents, gain }]: the same sound several times over, detuned (default: once)
  //   filter { type, freq, q, lfo: { hz, octaves } }: a filter on this sound, its cutoff swept by an oscillator
  //   to     where it goes (default: the master); sends: [[node, gain]] for more places
  io.play = ({ buffer, when, offset = 0, dur, gain = 1, rate = 1, scoop = 0, fall = 0, decay = false, att = 0.003, rel = 0, loop = null, layers = null, filter = null, to = null, sends = null }) => {
    const ctx = io.ctx;
    offset = Math.max(0, Math.min(offset, buffer.duration - 0.01));
    const there = (buffer.duration - offset) / rate;
    dur = Math.max(0.02, loop ? dur ?? there : Math.min(dur ?? Infinity, there));
    const g = ctx.createGain(), end = when + dur, a = Math.min(att, dur * 0.5), made = [g];
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(gain, when + a);
    if (decay) g.gain.exponentialRampToValueAtTime(gain * 0.02, end);
    else g.gain.setValueAtTime(gain, when + Math.max(a + 0.001, dur - 0.012));
    g.gain.linearRampToValueAtTime(0, end + (decay ? 0.006 : rel));
    const off = end + (decay ? 0.006 : rel) + 0.03;
    let head = g, lfo = null;
    if (filter) {
      const f = head = ctx.createBiquadFilter();
      f.type = filter.type || 'lowpass';
      f.Q.value = filter.q ?? 1;
      f.frequency.value = filter.freq * (filter.lfo ? 2 ** (filter.lfo.octaves / 2) : 1); // the oscillator swings it this far either side
      if (filter.lfo) {
        lfo = ctx.createOscillator();
        const depth = ctx.createGain();
        lfo.frequency.value = filter.lfo.hz;
        depth.gain.value = filter.lfo.octaves * 600; // cents
        lfo.connect(depth).connect(f.detune);
        lfo.start(when);
        lfo.stop(off);
        made.push(depth);
      }
      f.connect(g);
      made.push(f);
    }
    g.connect(to || io.master);
    if (sends) for (const [node, amount] of sends) { const s = ctx.createGain(); s.gain.value = amount; g.connect(s).connect(node); made.push(s); }
    let first = null;
    for (const layer of layers || [null]) {
      const src = ctx.createBufferSource(), r = src.playbackRate, x = rate * (layer ? 2 ** ((layer.cents || 0) / 1200) : 1);
      src.buffer = buffer;
      if (loop) { src.loop = true; src.loopStart = loop[0]; src.loopEnd = loop[1]; }
      if (scoop) {
        r.setValueAtTime(x * 2 ** (scoop / 12), when);
        r.exponentialRampToValueAtTime(x, when + Math.min(0.09, dur * 0.5));
      } else r.setValueAtTime(x, when);
      if (fall) {
        r.setValueAtTime(x, when + dur * 0.5);
        r.exponentialRampToValueAtTime(x * 2 ** (fall / 12), end);
      }
      if (layer && layer.gain != null && layer.gain !== 1) { const lg = ctx.createGain(); lg.gain.value = layer.gain; src.connect(lg).connect(head); made.push(lg); } else src.connect(head);
      src.start(when, offset);
      src.stop(off);
      sounding.add(src);
      if (first) src.onended = () => sounding.delete(src);
      else first = src;
    }
    first.onended = () => { sounding.delete(first); for (const n of made) n.disconnect(); };
    return first;
  };
  io.stopAll = () => {
    for (const s of sounding) { try { s.stop(); } catch {} }
    sounding.clear();
  };
  return io;
}
