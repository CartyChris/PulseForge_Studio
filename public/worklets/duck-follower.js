// PulseForge sidechain follower: how loud the key is, 0–1, rising at `attack` and falling at `release` (seconds).
class PFDuckFollower extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "attack", defaultValue: 0.005, minValue: 0.0005, maxValue: 1, automationRate: "k-rate" },
      { name: "release", defaultValue: 0.12, minValue: 0.005, maxValue: 2, automationRate: "k-rate" },
    ];
  }
  constructor() { super(); this.env = 0; this.alive = true; this.port.onmessage = () => { this.alive = false; }; }
  process(inputs, outputs, p) {
    const key = inputs[0], out = outputs[0][0];
    const up = 1 - Math.exp(-1 / (sampleRate * p.attack[0])), down = 1 - Math.exp(-1 / (sampleRate * p.release[0]));
    for (let i = 0; i < out.length; i++) {
      let x = 0;
      for (let c = 0; c < key.length; c++) x = Math.max(x, Math.abs(key[c][i]));
      if (!(x < 1e6)) x = 0; // NaN and infinities would keep the channel shut for good
      this.env += (x - this.env) * (x > this.env ? up : down);
      out[i] = Math.min(1, this.env * 1.6); // a kick peaks near 0.6–0.9: full depth at a normal level
    }
    return this.alive; // a processor that says true forever is never let go
  }
}
registerProcessor("pf-duck", PFDuckFollower);
