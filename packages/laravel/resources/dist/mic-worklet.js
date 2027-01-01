// src/mic-worklet.ts
var OtolithMicProcessor = class extends AudioWorkletProcessor {
  ratio = sampleRate / 16e3;
  t = 0;
  prev = 0;
  prevFiltered = 0;
  output = [];
  constructor() {
    super();
    this.port.onmessage = (event) => {
      if (event.data !== "flush") return;
      if (this.output.length > 0) {
        const out = Float32Array.from(this.output);
        this.output = [];
        this.port.postMessage(out, [out.buffer]);
      }
      this.port.postMessage("flushed");
    };
  }
  process(inputs) {
    const channels = inputs[0];
    if (!channels || !channels[0]) return true;
    const first = channels[0];
    const n = first.length;
    const mixed = new Float32Array(n);
    if (channels.length > 1) {
      for (const channel of channels) {
        for (let j = 0; j < n; j++) {
          mixed[j] = (mixed[j] ?? 0) + (channel[j] ?? 0) / channels.length;
        }
      }
    } else {
      mixed.set(first);
    }
    const ratio = this.ratio;
    const filtered = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const a = j > 0 ? mixed[j - 1] : this.prev;
      const b = mixed[j];
      const d = j + 1 < n ? mixed[j + 1] : b;
      filtered[j] = ratio >= 2 ? (a + b + d) / 3 : b;
    }
    let t = this.t;
    while (t < n - 1) {
      const k = Math.floor(t);
      const f = t - k;
      const a = k < 0 ? this.prevFiltered : filtered[k];
      this.output.push(a + (filtered[k + 1] - a) * f);
      t += ratio;
    }
    this.t = t - n;
    this.prev = mixed[n - 1];
    this.prevFiltered = filtered[n - 1];
    if (this.output.length >= 640) {
      const out = Float32Array.from(this.output);
      this.output = [];
      this.port.postMessage(out, [out.buffer]);
    }
    return true;
  }
};
registerProcessor("otolith-mic", OtolithMicProcessor);
//# sourceMappingURL=mic-worklet.js.map
