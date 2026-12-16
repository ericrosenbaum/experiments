// Forwards microphone audio to the main thread in ~10 ms blocks, each stamped
// with the audio-clock frame of its first sample, so what you play can be
// placed on the same timeline as what the page plays.
class Tap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(512);
    this.n = 0;
    this.frame = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      if (this.n === 0) this.frame = currentFrame;
      this.buf.set(ch, this.n);
      this.n += ch.length;
      if (this.n >= this.buf.length) {
        this.port.postMessage({ buf: this.buf.slice(0), frame: this.frame });
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('tap', Tap);
