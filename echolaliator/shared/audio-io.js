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
  io.play = ({ buffer, when, offset = 0, dur, gain = 1, rate = 1, scoop = 0, fall = 0, decay = false }) => {
    const ctx = io.ctx;
    offset = Math.max(0, Math.min(offset, buffer.duration - 0.01));
    dur = Math.max(0.02, Math.min(dur ?? Infinity, (buffer.duration - offset) / rate));
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = buffer;
    const r = src.playbackRate;
    if (scoop) {
      r.setValueAtTime(rate * 2 ** (scoop / 12), when);
      r.exponentialRampToValueAtTime(rate, when + Math.min(0.09, dur * 0.5));
    } else r.setValueAtTime(rate, when);
    if (fall) {
      r.setValueAtTime(rate, when + dur * 0.5);
      r.exponentialRampToValueAtTime(rate * 2 ** (fall / 12), when + dur);
    }
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(gain, when + 0.003);
    if (decay) g.gain.exponentialRampToValueAtTime(gain * 0.02, when + dur);
    else g.gain.setValueAtTime(gain, when + Math.max(0.004, dur - 0.012));
    g.gain.linearRampToValueAtTime(0, when + dur + (decay ? 0.006 : 0));
    src.connect(g).connect(io.master);
    src.start(when, offset);
    src.stop(when + dur + 0.03);
    sounding.add(src);
    src.onended = () => { sounding.delete(src); g.disconnect(); };
    return src;
  };
  io.stopAll = () => {
    for (const s of sounding) { try { s.stop(); } catch {} }
    sounding.clear();
  };
  return io;
}
