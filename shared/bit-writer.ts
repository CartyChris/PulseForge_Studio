/** Writes numbers of any width, most significant bit first (FLAC and MP3 streams). */
export class BitWriter {
  buf = new Uint8Array(1 << 16);
  len = 0;
  private acc = 0;
  private n = 0;
  /** bits written since the last whole byte */
  get pending(): number { return this.n; }
  /** `v` is taken modulo 2^bits, so negative numbers come out as two's complement; bits <= 32. */
  put(v: number, bits: number): void {
    if (bits > 16) { this.put(Math.floor(v / 65536), bits - 16); this.put(v & 0xffff, 16); return; }
    this.acc = (this.acc << bits) | (v & ((1 << bits) - 1));
    this.n += bits;
    while (this.n >= 8) { this.n -= 8; this.byte((this.acc >>> this.n) & 255); }
    this.acc &= (1 << this.n) - 1;
  }
  private byte(b: number): void {
    if (this.len === this.buf.length) { const bigger = new Uint8Array(this.len * 2); bigger.set(this.buf); this.buf = bigger; }
    this.buf[this.len++] = b;
  }
  align(): void { if (this.n) this.put(0, 8 - this.n); }
}
