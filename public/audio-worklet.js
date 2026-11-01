class PCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(1600);
    this.offset = 0;
    this.peak = 0;
    this.port.onmessage = event => {
      if (event.data === 'flush') {
        this.flush();
        this.port.postMessage({ flushed: true });
      }
    };
  }
  flush() {
    if (!this.offset) return;
    const data = this.samples.slice(0, this.offset).buffer;
    this.port.postMessage({ data, level: this.peak }, [data]);
    this.offset = 0;
    this.peak = 0;
  }
  process(inputs) {
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let value = 0;
      for (const channel of channels) value += channel[i] || 0;
      value = Math.max(-1, Math.min(1, value / channels.length));
      this.peak = Math.max(this.peak, Math.abs(value));
      this.samples[this.offset++] = Math.round(value * (value < 0 ? 32768 : 32767));
      if (this.offset === this.samples.length) this.flush();
    }
    // Outputs stay silent, so microphone/system audio is never played back.
    return true;
  }
}
registerProcessor('pcm-capture', PCMProcessor);
