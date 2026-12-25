// Audio in and out, shared by the chat and the looper: one AudioContext, the
// microphone (as time-stamped chunks), and a function that plays a piece of a
// buffer with a click-free envelope, a pitch shift and optional bends.
//
// iOS decides where sound goes from the page's audio session, and with the
// microphone open it tends to pick the earpiece. Without headphones we copy
// what browser video calls do there (echo cancellation on, playback through
// an <audio> element). Overrides for trying things on a real phone:
//   ?ec=0|1  ?out=el|ctx  ?session=auto|par
// Echo cancellation is the phone's voice processing: it is built for speech and thins out or
// drops other sounds (instruments, claps), so it is only used when there is no way round it.
// Once the microphone is open we can see what is plugged in: with headphones of any kind
// (their microphone appears in the list) echo cancellation goes off and sound comes straight
// from the audio context.
const HEADPHONES = /airpods|headphone|headset|earbud|earphone|buds|beats|bluetooth|hands-?free/i;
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
  let outEl = null, micStream = null, micNode = null, busy = false, limiter = null, micId = null, tape = null;
  io.mics = []; // [{ id, label }], known once the microphone has been opened

  const setSession = (type) => {
    try { if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type; } catch {}
  };

  // Call from a tap or click: browsers only start audio on a user gesture.
  io.ensure = () => {
    if (!io.ctx) {
      const ctx = io.ctx = given || new AudioContext({ latencyHint: 'interactive' });
      io.sr = ctx.sampleRate;
      io.master = ctx.createGain();
      limiter = ctx.createDynamicsCompressor(); // many layered slices must not clip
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
        io.fallback = () => { if (outEl) outEl.pause(); outEl = null; io.fallback = null; limiter.disconnect(); limiter.connect(ctx.destination); if (tape) limiter.connect(tape.node); };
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
    if (outEl && outEl.paused) outEl.play().catch(() => { if (outEl && io.fallback) io.fallback(); });
    return io.ctx;
  };

  io.openMic = async () => {
    if (given) { io.ensure(); io.micOpen = true; return; }
    if (micStream || busy) return;
    busy = true;
    try {
      const ctx = io.ensure();
      setSession(cfg.session);
      const open = () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: cfg.ec, noiseSuppression: false, autoGainControl: false, ...(micId ? { deviceId: { exact: micId } } : {}) } })
        .catch((err) => { if (!micId) throw err; micId = null; return open(); }); // the chosen microphone has gone: whichever there is
      let stream = await open();
      try { io.mics = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId).map((d) => ({ id: d.deviceId, label: d.label || 'Microphone' })); } catch {}
      io.micLabel = stream.getAudioTracks()[0].label;
      io.headphones = HEADPHONES.test(io.micLabel) || io.mics.some((m) => HEADPHONES.test(m.label));
      if (loud && io.headphones && cfg.ec && Q.get('ec') == null) { // headphones: no need for the phone's voice processing
        cfg.ec = false;
        stream.getTracks().forEach((t) => t.stop());
        stream = await open();
        if (io.fallback && Q.get('out') == null) io.fallback();
      }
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
      if (tape) stream.source.connect(tape.mic);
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

  // Use another microphone (an id from io.mics); with headphones in, the phone's own is usually the better one.
  io.useMic = async (id) => {
    micId = id || null;
    if (micStream) { io.closeMic(); await io.openMic(); }
  };

  // Record what comes out (after the limiter) to a compressed file: AAC in an .m4a where the
  // browser can (Safari, and so every browser on iOS), otherwise Opus in a .webm.
  // The microphone can be let into the file too (io.tapeMic), so that it holds what went in as
  // well as what came out. It has a limiter of its own, and is never heard.
  io.startRecording = () => {
    io.ensure();
    if (tape || typeof MediaRecorder === 'undefined') return false;
    const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
    const node = io.ctx.createMediaStreamDestination(), parts = [];
    let rec;
    try { rec = new MediaRecorder(node.stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 192000 }); } catch { return false; }
    limiter.connect(node);
    const mic = io.ctx.createGain(), hold = io.ctx.createDynamicsCompressor();
    mic.gain.value = 0;
    Object.assign(hold.threshold, { value: -10 });
    Object.assign(hold.ratio, { value: 12 });
    Object.assign(hold.attack, { value: 0.002 });
    mic.connect(hold).connect(node);
    if (micStream) micStream.source.connect(mic);
    rec.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
    rec.start(1000);
    tape = { node, rec, parts, mic, hold, on: false, type: rec.mimeType || type };
    return true;
  };
  // Let the microphone into the recording, or shut it out again. Raw, it is quieter than the loop made from it.
  io.tapeMic = (on) => {
    if (!tape || tape.on === !!on) return;
    tape.on = !!on;
    tape.mic.gain.setTargetAtTime(on ? 1.8 : 0, io.ctx.currentTime, 0.015);
  };
  io.stopRecording = () => new Promise((done) => {
    if (!tape) return done(null);
    const { node, rec, parts, type, mic, hold } = tape;
    rec.onstop = () => {
      try { limiter.disconnect(node); mic.disconnect(); hold.disconnect(); if (micStream) micStream.source.disconnect(mic); } catch {}
      tape = null;
      const mime = (type || 'audio/webm').split(';')[0];
      done({ blob: new Blob(parts, { type: mime }), ext: mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm' });
    };
    rec.stop();
  });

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
  //   filter { type, freq, q, lfo: { hz, octaves } }: a filter on this sound, its cutoff swept by an oscillator;
  //          or { env: [[seconds, hz], ...] } for a cutoff that moves through those points
  //   sag    the level it has sunk to by its end, as a share of gain (default 1: it holds)
  //   vib    { hz, cents, after }: vibrato, coming in `after` seconds into the note
  //   pan    { at, hz, depth }: where it sits from left (-1) to right (1), and how it drifts
  //   to     where it goes (default: the master); sends: [[node, gain]] for more places
  io.play = ({ buffer, when, offset = 0, dur, gain = 1, rate = 1, scoop = 0, fall = 0, decay = false, att = 0.003, rel = 0, sag = 1, loop = null, layers = null, filter = null, vib = null, pan = null, to = null, sends = null }) => {
    const ctx = io.ctx;
    offset = Math.max(0, Math.min(offset, buffer.duration - 0.01));
    const there = (buffer.duration - offset) / rate;
    dur = Math.max(0.02, loop ? dur ?? there : Math.min(dur ?? Infinity, there));
    const g = ctx.createGain(), end = when + dur, a = Math.min(att, dur * 0.5), made = [g];
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(gain, when + a);
    if (decay) g.gain.exponentialRampToValueAtTime(gain * 0.02, end);
    else if (sag !== 1) g.gain.linearRampToValueAtTime(gain * sag, Math.max(when + a + 0.001, end));
    else g.gain.setValueAtTime(gain, when + Math.max(a + 0.001, dur - 0.012));
    g.gain.linearRampToValueAtTime(0, end + (decay ? 0.006 : Math.max(rel, sag !== 1 ? 0.012 : 0)));
    const off = end + (decay ? 0.006 : Math.max(rel, 0.012)) + 0.03;
    let head = g, lfo = null;
    if (filter) {
      const f = head = ctx.createBiquadFilter();
      f.type = filter.type || 'lowpass';
      f.Q.value = filter.q ?? 1;
      if (filter.env) { // the cutoff moves through these points; an oscillator swings it either side of them
        try { f.frequency.automationRate = f.detune.automationRate = 'k-rate'; } catch {} // slow movement: worked out once a block, not once a sample
        f.frequency.setValueAtTime(filter.env[0][1], when);
        for (const [t, hz] of filter.env.slice(1)) f.frequency.exponentialRampToValueAtTime(hz, when + Math.max(0.01, Math.min(t, dur)));
      } else f.frequency.value = filter.freq * (filter.lfo ? 2 ** (filter.lfo.octaves / 2) : 1); // freq is the bottom of the oscillator's swing
      if (filter.lfo) {
        lfo = ctx.createOscillator();
        const depth = ctx.createGain();
        lfo.frequency.value = filter.lfo.hz;
        depth.gain.value = filter.lfo.octaves * 600; // cents either side
        lfo.connect(depth).connect(f.detune);
        lfo.start(when);
        lfo.stop(off);
        made.push(depth);
      }
      f.connect(g);
      made.push(f);
    }
    let tail = g;
    if (pan && ctx.createStereoPanner) { // a place from left to right, drifting
      const p = tail = ctx.createStereoPanner();
      p.pan.value = pan.at || 0;
      try { p.pan.automationRate = 'k-rate'; } catch {}
      if (pan.hz) { const o = ctx.createOscillator(), d = ctx.createGain(); o.frequency.value = pan.hz; d.gain.value = pan.depth || 0; o.connect(d).connect(p.pan); o.start(when); o.stop(off); made.push(d); }
      g.connect(p);
      made.push(p);
    }
    let wav = null;
    if (vib) { // a vibrato that comes in after a while
      const o = ctx.createOscillator();
      wav = ctx.createGain();
      o.frequency.value = vib.hz;
      wav.gain.setValueAtTime(0, when + Math.min(vib.after || 0, dur));
      wav.gain.linearRampToValueAtTime(vib.cents, when + Math.min((vib.after || 0) + 0.6, Math.max(dur, 0.01) + 0.6));
      o.connect(wav);
      o.start(when);
      o.stop(off);
      made.push(wav);
    }
    tail.connect(to || io.master);
    if (sends) for (const [node, amount] of sends) { const s = ctx.createGain(); s.gain.value = amount; g.connect(s).connect(node); made.push(s); } // sends are taken before the panner: one channel is half the work for the hall
    let first = null;
    for (const layer of layers || [null]) {
      const src = ctx.createBufferSource(), r = src.playbackRate, x = rate * (layer ? 2 ** ((layer.cents || 0) / 1200) : 1);
      src.buffer = buffer;
      if (wav) wav.connect(src.detune);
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
