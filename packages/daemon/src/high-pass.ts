/**
 * Mikrofon hattı için biquad high-pass filtre (RBJ cookbook, Butterworth Q).
 * Durum (x1/x2/y1/y2) chunk'lar arasında korunur; her chunk sıfırdan başlamaz.
 */
export class HighPassFilter {
  readonly cutoffHz: number;
  readonly sampleRate: number;
  readonly enabled: boolean;
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(cutoffHz = 180, sampleRate = 16000) {
    this.cutoffHz = cutoffHz;
    this.sampleRate = sampleRate;
    this.enabled = Number.isFinite(cutoffHz) && cutoffHz > 0;
    if (!this.enabled) return;

    // Nyquist üstünü güvenli sınıra çek; normal kullanımda (180 Hz) etkisizdir.
    const fc = Math.min(cutoffHz, sampleRate * 0.499);
    const w0 = (2 * Math.PI * fc) / sampleRate;
    const cos = Math.cos(w0);
    const sin = Math.sin(w0);
    const alpha = sin / (2 * Math.SQRT1_2);
    const a0 = 1 + alpha;

    this.b0 = (1 + cos) / 2 / a0;
    this.b1 = -(1 + cos) / a0;
    this.b2 = (1 + cos) / 2 / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  process(chunk: Int16Array): Int16Array {
    if (!this.enabled) return chunk;
    const out = new Int16Array(chunk.length);
    for (let i = 0; i < chunk.length; i++) {
      const x = chunk[i];
      const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1;
      this.x1 = x;
      this.y2 = this.y1;
      this.y1 = y;
      const rounded = Math.round(y);
      out[i] = rounded > 32767 ? 32767 : rounded < -32768 ? -32768 : rounded;
    }
    return out;
  }

  reset(): void {
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }
}
